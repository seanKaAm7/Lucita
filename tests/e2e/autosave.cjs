const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { root, appBundle, launch, openWindow, setTheme, captureWithoutOverflow } = require('./ai-app-fixture.cjs');

const noteId = 'legacy';
const model = 'autosave-fixture';
const note = '배열 순회 방법을 정리한 합성 메모입니다.';
const lockedText = '실험 중 확인한 원본 문단입니다.';
const markdown = `# 배열 순회 실습\n\n${lockedText}\n\n코드는 변경하지 않는다.\n\n~~~js\nfor (const item of items) console.log(item);\n~~~\n\n`;
const fullEdit = markdown + '한글 조합이 끝난 뒤 저장한 점검 문장입니다.';
const replacement = '실험 중 확인한 내용을 한 문장으로 다시 적었다.';
const shots = path.join(root, '.devlog-local/e2e/autosave');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const byLabel = (scope, name) => scope.getByLabel(name, { exact: true });
const text = (scope, value) => scope.getByText(value, { exact: true });
const heading = (page) => page.getByRole('heading', { name: '자동 저장본 복구', exact: true });
const editor = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });
const blockEditor = (page) => page.getByRole('textbox', { name: '블록 Markdown 원문', exact: true });

function seedProfile(profile) {
  const setup = [
    'import json, sqlite3, sys',
    'from contextlib import closing',
    'sys.path.insert(0, sys.argv[1])',
    'import main, writing, drafts',
    'fixture = json.load(sys.stdin)',
    'with closing(sqlite3.connect(sys.argv[2])) as db:',
    '    main.initialize_database(db)',
    '    note = main.invoke(db, "library.save", {"noteId": "legacy", "text": fixture["note"], "expectedRevision": 0})',
    '    with db:',
    '        snapshot = writing.snapshot_request(db, note["id"], note["revision"], 0)["snapshotId"]',
    '        draft_id = drafts.create(db, note["id"], snapshot, "openai", fixture["model"], fixture["markdown"])',
    '    entry = drafts.get_draft(db, draft_id)',
    '    locked = next(block for block in entry["blocks"] if block["text"].strip() == fixture["locked"])',
    '    main.invoke(db, "drafts.lock", {"id": draft_id, "blockId": locked["id"], "expectedRevision": entry["revision"], "locked": True})',
    '    print(json.dumps(drafts.get_draft(db, draft_id), ensure_ascii=False))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-c', setup, path.join(root, 'engine'), path.join(profile, 'devlog.sqlite3')], {
    input: JSON.stringify({ note, markdown, model, locked: lockedText }), encoding: 'utf8', timeout: 10_000,
  }));
}

function ipc(page, method, params = {}) {
  const [domain, action] = method.split('.');
  return page.evaluate(({ domain, action, params }) => window.devlog[domain][action](params), { domain, action, params });
}

async function activate(page, name) {
  const control = page.getByRole('button', { name, exact: true, disabled: false });
  await control.waitFor();
  await control.focus();
  assert.ok(await control.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Enter');
}

const state = (page, id) => ipc(page, 'drafts.getAutosave', { id });
const savedDraft = (page, id) => ipc(page, 'drafts.get', { id });
const versions = (page, id) => ipc(page, 'drafts.versions', { id });

async function waitForState(page, id, matches) {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const value = await state(page, id);
    if (matches(value)) return value;
    await page.waitForTimeout(100);
  }
  throw new Error('자동 저장본의 내용 또는 버전이 일치하지 않습니다.');
}

async function waitForCopy(page, id, expectedMarkdown, blockId = null) {
  const result = await waitForState(page, id, ({ copy }) => copy?.markdown === expectedMarkdown && copy.blockId === blockId);
  assert.ok(Number.isInteger(result.copy.savedAt) && result.copy.savedAt > 0);
  return result;
}

async function waitForEmpty(page, id, minimumVersion) {
  return waitForState(page, id, entry => entry.copy === null && entry.version >= minimumVersion);
}

async function expectMemo(page) {
  await page.waitForFunction((expected) => {
    const input = document.querySelector('textarea[aria-label="메모"]');
    return input?.value === expected && !input.readOnly;
  }, note);
}

async function openDraft(page, needsRecovery = false) {
  await activate(page, '저장된 초안');
  await openFromList(page, needsRecovery);
}

async function openFromList(page, needsRecovery) {
  const list = page.getByRole('list', { name: '저장된 초안 목록', exact: true });
  const row = list.getByRole('button', { name: /autosave-fixture/ });
  await row.waitFor();
  assert.equal(await text(row, '자동 저장본 있음').count(), Number(needsRecovery));
  await row.focus();
  await page.keyboard.press('Enter');
  if (needsRecovery) await heading(page).waitFor();
  else await editor(page).waitFor();
}

async function verifyComposition(page, original) {
  const field = editor(page);
  assert.equal(await field.inputValue(), markdown);
  await field.focus();
  await field.evaluate((input) => {
    input.setSelectionRange(input.value.length, input.value.length);
    input.imeEvents = [];
    for (const name of ['compositionstart', 'compositionend'])
      input.addEventListener(name, () => input.imeEvents.push(name), { once: true });
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
    assert.equal(await field.inputValue(), markdown + 'ㅎ');
    // 입력이 멈춘 일반 편집이라면 이미 저장되어야 하는 시간까지 조합을 유지한다.
    await page.waitForTimeout(1_100);
    assert.deepEqual(await state(page, original.id), { version: 0, copy: null });
    assert.deepEqual(await field.evaluate(input => input.imeEvents), ['compositionstart']);
    await cdp.send('Input.insertText', { text: fullEdit.slice(markdown.length) });
    assert.deepEqual(await field.evaluate(input => input.imeEvents), ['compositionstart', 'compositionend']);
    assert.equal(await field.inputValue(), fullEdit);
  } finally {
    await cdp.detach();
  }
  const recovery = await waitForCopy(page, original.id, fullEdit);
  assert.equal(recovery.copy.baseRevision, original.revision);
  await text(page, '복구용으로 자동 저장됨').waitFor();
  assert.deepEqual(await savedDraft(page, original.id), original);
  return recovery;
}

async function exitAfterRendererCrash(app, profile) {
  const expected = await fs.realpath(profile);
  const actual = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(await fs.realpath(actual), expected);
  const reason = await app.evaluate(async ({ app, BrowserWindow }, checkedProfile) => {
    const windows = BrowserWindow.getAllWindows();
    if (app.getPath('userData') !== checkedProfile || windows.length !== 1) {
      throw new Error('격리한 검수 창만 중단할 수 있습니다.');
    }
    const contents = windows[0].webContents;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('렌더러 종료 이벤트를 받지 못했습니다.')), 10_000);
      contents.once('render-process-gone', (_event, details) => {
        clearTimeout(timeout);
        resolve(details.reason);
      });
      contents.forcefullyCrashRenderer();
    });
  }, actual);
  assert.ok(reason === 'crashed' || reason === 'killed', `예상과 다른 종료 상태 ${reason}`);
  await app.close();
}

async function verifyFullRecovery(page, original, recovery) {
  await expectMemo(page);
  await openDraft(page, true);
  assert.equal(await byLabel(page, '저장한 초안').textContent(), markdown);
  assert.equal(await byLabel(page, '자동 저장본').textContent(), fullEdit);
  await heading(page).scrollIntoViewIfNeeded();
  await captureWithoutOverflow(page, 'fixture-autosave-light.png', shots);
  await activate(page, '저장된 초안');
  assert.deepEqual(await state(page, original.id), recovery);
  await openFromList(page, true);
  await activate(page, '편집 이어가기');
  await editor(page).waitFor();
  assert.equal(await editor(page).inputValue(), fullEdit);
  assert.deepEqual(await savedDraft(page, original.id), original);
  await activate(page, '변경 취소');
  await button(page, '변경 취소').waitFor({ state:'hidden' });
  assert.equal(await editor(page).inputValue(), markdown);
  assert.deepEqual(await waitForEmpty(page, original.id, recovery.version + 1), {
    version: recovery.version + 1, copy: null,
  });
}

async function editLockedBlock(page, original) {
  const locked = original.blocks.find((block) => block.locked);
  const index = original.blocks.indexOf(locked);
  await activate(page, '블록 편집');
  await byLabel(page, '편집할 블록').selectOption(String(index));
  assert.equal(await blockEditor(page).inputValue(), locked.text);
  const newBlockText = locked.text.replace(lockedText, replacement);
  await blockEditor(page).fill(newBlockText);
  const recovery = await waitForCopy(page, original.id, markdown.replace(lockedText, replacement), locked.id);
  assert.equal(recovery.copy.baseRevision, original.revision);
  assert.deepEqual(await savedDraft(page, original.id), original);
  return { locked, newBlockText, recovery };
}

async function storeRecoveredBlock(app, page, original, { locked, newBlockText, recovery }) {
  await expectMemo(page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 760));
  await page.waitForFunction(() => innerWidth <= 560);
  await setTheme(page, 'dark');
  await openDraft(page, true);
  assert.deepEqual(await state(page, original.id), recovery);
  assert.ok(await button(page, '편집 이어가기').evaluate(element =>
    element.getBoundingClientRect().bottom <= element.closest('.workspace').getBoundingClientRect().bottom));
  for (const mark of ['del', 'ins']) {
    assert.ok(await page.locator('.draft-recovery ' + mark).first().evaluate(element => {
      const box = element.closest('pre').getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return rect.top >= box.top && rect.bottom <= box.bottom;
    }));
  }
  await captureWithoutOverflow(page, 'fixture-autosave-narrow-dark.png', shots);
  await activate(page, '편집 이어가기');
  await blockEditor(page).waitFor();
  assert.equal(await blockEditor(page).inputValue(), newBlockText);
  await button(page, '블록 고정 해제').waitFor();
  await blockEditor(page).focus();
  await page.keyboard.press('Meta+S');
  assert.deepEqual(await waitForEmpty(page, original.id, recovery.version + 1), {
    version: recovery.version + 1, copy: null,
  });
  const saved = await savedDraft(page, original.id);
  assert.equal(saved.revision, original.revision + 1);
  assert.equal(saved.markdown, recovery.copy.markdown);
  assert.deepEqual(saved.blocks, original.blocks.map((block) => block.id === locked.id
    ? { ...block, text: newBlockText } : block));
  return saved;
}

async function rejectStaleRecovery(page, saved) {
  await activate(page, '메모 편집');
  await expectMemo(page);
  const previous = await state(page, saved.id);
  const outdatedText = saved.markdown + '복구본에만 있는 합성 문장입니다.';
  const input = {
    id: saved.id, expectedRevision: saved.revision, expectedAutosaveVersion: previous.version,
    markdown: outdatedText, blockId: null,
  };
  const stale = await ipc(page, 'drafts.autosave', input);
  const current = await ipc(page, 'drafts.save', {
    id: saved.id, expectedRevision: saved.revision, markdown: saved.markdown + '다른 창에서 확정한 문장입니다.',
  });
  await assert.rejects(ipc(page, 'drafts.autosave', { ...input, expectedAutosaveVersion: stale.version }), /CONFLICT/);
  await openDraft(page, true);
  assert.equal(await byLabel(page, '저장한 초안').textContent(), current.markdown);
  assert.equal(await byLabel(page, '자동 저장본').textContent(), outdatedText);
  assert.ok(await button(page, '편집 이어가기').isDisabled());
  await button(page, '자동 저장본 복사').waitFor();
  await activate(page, '자동 저장본 버리기');
  await activate(page, '삭제 취소');
  assert.deepEqual(await state(page, saved.id), stale);
  await activate(page, '자동 저장본 버리기');
  await activate(page, '자동 저장본 삭제 확인');
  await editor(page).waitFor();
  assert.equal(await editor(page).inputValue(), current.markdown);
  assert.deepEqual(await waitForEmpty(page, saved.id, stale.version + 1), {
    version: stale.version + 1, copy: null,
  });
  assert.deepEqual(await savedDraft(page, saved.id), current);
}

async function run() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-autosave-e2e-'));
  let app;
  try {
    const original = seedProfile(profile);
    await fs.mkdir(shots, { recursive: true });
    app = await launch(appBundle, profile);
    let page = await openWindow(app, profile);
    await expectMemo(page);
    await setTheme(page, 'light');
    await openDraft(page);
    const initialVersions = await versions(page, original.id);
    const recovery = await verifyComposition(page, original);
    assert.deepEqual(await versions(page, original.id), initialVersions);
    await exitAfterRendererCrash(app, profile);
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    await verifyFullRecovery(page, original, recovery);
    const blockEdit = await editLockedBlock(page, original);
    assert.deepEqual(await versions(page, original.id), initialVersions);
    await exitAfterRendererCrash(app, profile);
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    const saved = await storeRecoveredBlock(app, page, original, blockEdit);
    const history = await versions(page, original.id);
    assert.equal(history[0].revision, saved.revision);
    assert.deepEqual(history.slice(1), initialVersions);
    await rejectStaleRecovery(page, saved);
    assert.deepEqual(await ipc(page, 'ai.usage'), []);
    assert.equal(await page.evaluate(async () => (await window.devlog.readNote({ noteId: 'legacy' })).text), note);
    console.log('원본 arm64 앱에서 한글 조합, 자동 저장과 강제 중단 복구, 고정 문단 저장·취소·충돌 검증 통과');
  } catch (error) {
    const page = app?.windows()[0];
    if (page && !page.isClosed()) {
      console.error(await page.locator('body').ariaSnapshot({ timeout: 2_000 }).catch(() => '검수 창이 닫혔습니다.'));
      // 실패 시 미저장 경고가 원래의 검사 결과를 가리지 않게 임시 창만 정리한다.
      const appProfile = await app.evaluate(({app}) => app.getPath('userData'));
      if (await fs.realpath(appProfile) === await fs.realpath(profile)) {
        await app.evaluate(({BrowserWindow}) => {
          for (const win of BrowserWindow.getAllWindows()) win.destroy();
        }).catch(() => {});
      }
    }
    throw error;
  } finally {
    if (app) {
      await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await app.close().catch(() => {});
    }
    await fs.rm(profile, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
