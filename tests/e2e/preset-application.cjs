const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { root, openWindow, prepareFixture, setTheme, captureWithoutOverflow } = require('./ai-app-fixture.cjs');
const fixture = require('./preset-application-fixture.json');

const noteId = 'legacy';
const openai = { provider: 'openai', model: 'fixture-openai-preset' };
const gemini = { provider: 'gemini', model: 'fixture-gemini-preset' };
const shots = path.join(root, '.devlog-local/e2e/preset-application');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const label = (scope, name) => scope.getByLabel(name, { exact: true });
const text = (scope, content) => scope.getByText(content, { exact: true });
const heading = (scope, name) => scope.getByRole('heading', { name, exact: true });
const memo = (page) => page.getByRole('textbox', { name: '메모', exact: true });
const draftEditor = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });
const presetPanel = (page) => page.locator('details.draft-preset-application');

async function activate(page, name, scope = page) {
  const control = scope.getByRole('button', { name, exact: true, disabled: false });
  await control.waitFor({ state: 'visible' });
  await control.focus();
  assert.ok(await control.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Enter');
}

function ipc(page, method, params = {}) {
  return page.evaluate(({ method, params }) => {
    const [name, action] = method.split('.');
    return action ? window.devlog[name][action](params) : window.devlog[name](params);
  }, { method, params });
}

const draft = (page, id) => ipc(page, 'drafts.get', { id });
const history = (page, id) => ipc(page, 'drafts.versions', { id });
const byText = (entry, content) => entry.blocks.find((block) => block.text.trimEnd() === content);
const masked = (rules) => rules.replaceAll(fixture.excluded, '[비공개]');

async function assertUsage(page, openaiRequests, geminiRequests) {
  const models = [[gemini, geminiRequests], [openai, openaiRequests]];
  assert.deepEqual(await ipc(page, 'ai.usage'), models.filter(([, requests]) => requests).map(([selection, requests]) => ({
    ...selection, requests, inputTokens: requests * 18, outputTokens: requests * 7, totalTokens: requests * 25, missingUsage: 0,
  })));
}

async function waitForSaved(page, id, predicate) {
  await page.waitForFunction(async ({ id, predicate }) => {
    const saved = await window.devlog.drafts.get({ id });
    if (predicate.lockedId) return saved.blocks.find(({ id }) => id === predicate.lockedId)?.locked;
    if (predicate.proposals !== undefined) return saved.presetProposals?.length === predicate.proposals;
    return saved.revision === predicate.revision;
  }, { id, predicate }, { polling: 150 });
  return draft(page, id);
}

async function choosePreset(page, preset) {
  const panel = presetPanel(page);
  const summary = panel.locator(':scope > summary');
  await summary.waitFor({ state: 'visible' });
  if (!await panel.evaluate((element) => element.open)) await summary.press('Enter');
  const picker = label(panel, '수정용 프리셋');
  await picker.selectOption(`${preset.id}:${preset.version}`);
  assert.equal(await picker.locator('option:checked').textContent(), `${preset.name} · v${preset.version}`);
  const rules = label(panel, '수정용 프리셋 작성 규칙');
  await rules.waitFor();
  assert.equal(await rules.textContent(), masked(preset.rules));
  await text(panel, `적용할 글 유형 · ${fixture.articleType}`).waitFor();
  return panel;
}

async function selectBlock(page, entry, block) {
  const picker = label(page, '편집할 블록');
  if (!await picker.isVisible()) await activate(page, '블록 편집');
  const index = entry.blocks.indexOf(block);
  assert.ok(index >= 0);
  await selectBlockOption(page, picker, index);
  assert.equal(await picker.inputValue(), String(index));
}

async function selectBlockOption(page, select, index) {
  const enabled = select.and(page.locator('select:enabled'));
  await enabled.waitFor({ state: 'visible' });
  await enabled.focus();
  assert.ok(await enabled.evaluate((element) => element === document.activeElement));
  // macOS의 기본 선택 메뉴는 웹 콘텐츠가 보낸 방향키를 받지 않는다.
  await enabled.selectOption({ index });
  assert.equal(await select.evaluate((element) => element.selectedIndex), index);
}

async function capture(page, heading, filename) {
  await heading.evaluate((element) => element.closest('section').scrollIntoView({ block: 'center' }));
  for (const control of [heading, button(page, '프리셋 변경 수락')]) {
    assert.ok(await control.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const workspace = element.closest('.workspace').getBoundingClientRect();
      return bounds.top >= workspace.top && bounds.bottom <= workspace.bottom;
    }), '비교 제목과 수락 동작을 한 화면에 표시해야 합니다.');
  }
  await captureWithoutOverflow(page, filename, shots);
}

async function writeNote(page) {
  const editor = memo(page);
  await editor.focus();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', { text: 'ㅂ', selectionStart: 1, selectionEnd: 1 });
    await session.send('Input.insertText', { text: fixture.note });
  } finally {
    await session.detach();
  }
  await text(page, '로컬에 저장됨').waitFor();
  const saved = await ipc(page, 'readNote', { noteId });
  assert.equal(saved.text, fixture.note);
  assert.equal(saved.revision, 1);
  return saved;
}

async function prepareSettings(page) {
  for (const selection of [openai, gemini]) {
    await ipc(page, 'ai.saveKey', { provider: selection.provider, key: `devlog-e2e-${selection.provider}-preset` });
  }
  await ipc(page, 'ai.select', openai);
  await ipc(page, 'style.save', { expectedVersion: 0, rules: fixture.styleRules, examples: [fixture.styleExample] });
  const presets = {};
  for (const key of ['original', 'target', 'invalid', 'removeVerbatim', 'noChanges']) {
    presets[key] = await ipc(page, 'createPreset', fixture[key]);
  }
  await ipc(page, 'defaultPreset', { id: presets.original.id });
  const saved = await ipc(page, 'saveRequest', {
    noteId, expectedRevision: 0, mustInclude: '', exclude: '', instructions: fixture.instructions,
    presetId: presets.original.id, presetVersion: presets.original.version, articleType: fixture.articleType,
    constraints: [
      { id: 'meaning', kind: 'must_include_meaning', text: fixture.meaning, range: null },
      { id: 'verbatim', kind: 'preserve_verbatim', text: fixture.verbatim, range: null },
      { id: 'excluded', kind: 'exclude', text: fixture.excluded, range: null },
    ],
  });
  await page.reload();
  return { presets, saved };
}

async function setProvider(page, selection) {
  await activate(page, 'AI 설정');
  await heading(page, 'AI 설정').waitFor();
  await label(page, '제공자').selectOption(selection.provider);
  await activate(page, '연결 확인');
  await text(page, '키 인증에 성공했어요. 모델 1개를 조회했어요.').waitFor();
  await label(page, '모델').fill(selection.model);
  await activate(page, '모델 저장');
  await text(page, '초안 생성에 사용할 모델을 저장했어요.').waitFor();
  await activate(page, '편집 화면으로');
  await heading(page, 'AI 설정').waitFor({ state: 'hidden' });
  assert.deepEqual((await ipc(page, 'ai.settings')).selection, selection);
}

async function generateAndLock(page) {
  await activate(page, 'AI 초안 만들기');
  await heading(page, 'AI 초안').waitFor();
  await draftEditor(page).waitFor();
  const rows = await ipc(page, 'drafts.list', { noteId });
  assert.equal(rows.length, 1);
  const initial = await draft(page, rows[0].id);
  assert.equal(initial.generation.articleType, fixture.articleType);
  assert.equal(initial.writingContext.presetName, fixture.original.name);
  assert.equal(initial.generation.claims[0].status, 'matched');
  const protectedBlock = byText(initial, fixture.locked);
  await selectBlock(page, initial, protectedBlock);
  await activate(page, '블록 고정');
  return waitForSaved(page, initial.id, { lockedId: protectedBlock.id });
}

function applyParams(entry, preset, selection, blockId = null, requestRevision = 1) {
  return {
    id: entry.id, expectedRevision: entry.revision, presetId: preset.id, presetVersion: preset.version, requestRevision,
    blockId, ...selection,
  };
}

async function verifySingleAndCancel(page, entry, presets) {
  const target = byText(entry, fixture.explanation);
  const versions = await history(page, entry.id);
  const panel = await choosePreset(page, presets.target);
  await selectBlock(page, entry, byText(entry, fixture.locked));
  assert.ok(await button(panel, '선택 문단에 적용').isDisabled());
  await selectBlock(page, entry, byText(entry, fixture.code));
  assert.ok(await button(panel, '선택 문단에 적용').isDisabled());
  await assertUsage(page, 1, 0);

  await selectBlock(page, entry, target);
  await activate(page, '선택 문단에 적용', panel);
  const comparison = heading(page, '프리셋 변경 제안');
  await comparison.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === '프리셋 변경 제안');
  const pending = await waitForSaved(page, entry.id, { proposals: 1 });
  const [proposal] = pending.presetProposals;
  assert.equal(proposal.baseRevision, entry.revision);
  assert.equal(proposal.blockId, target.id);
  assert.equal(proposal.presetRules, masked(fixture.target.rules));
  assert.equal(proposal.articleType, fixture.articleType);
  assert.deepEqual(proposal.changes, [{ blockId: target.id, before: target.text, after: fixture.single + target.text.slice(fixture.explanation.length) }]);
  assert.deepEqual({ ...pending, presetProposals: [] }, entry);
  assert.deepEqual(await history(page, entry.id), versions);
  assert.equal((await label(page, '블록 원문').textContent()).trim(), fixture.explanation);
  assert.equal((await label(page, '프리셋 적용안').textContent()).trim(), fixture.single);
  await capture(page, comparison, 'fixture-preset-application-single-light.png');

  const cancel = button(page, '프리셋 변경 취소');
  await button(page, '프리셋 변경 수락').focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await cancel.evaluate(element => element === document.activeElement));
  await page.keyboard.press('Enter');
  await text(page, '프리셋 변경을 취소했어요.').waitFor();
  assert.deepEqual(await draft(page, entry.id), entry);
  assert.deepEqual(await history(page, entry.id), versions);
  await assertUsage(page, 2, 0);
}

async function verifyRejectedResponses(page, entry, presets) {
  const versions = await history(page, entry.id);
  await assert.rejects(ipc(page, 'ai.applyPreset',
    applyParams(entry, presets.target, gemini, byText(entry, fixture.locked).id)), /BLOCK_LOCKED/);
  await assert.rejects(ipc(page, 'ai.applyPreset',
    applyParams(entry, presets.target, gemini, byText(entry, fixture.code).id)), /BLOCK_UNSUPPORTED/);
  await assert.rejects(ipc(page, 'ai.applyPreset',
    applyParams(entry, { ...presets.target, version: presets.target.version + 1 }, gemini)), /CONFLICT/);
  await assertUsage(page, 2, 0);

  await assert.rejects(ipc(page, 'ai.applyPreset', applyParams(entry, presets.invalid, gemini)), /AI_INVALID_RESPONSE/);
  await assert.rejects(ipc(page, 'ai.applyPreset', applyParams(entry, presets.removeVerbatim, gemini)), /CONSTRAINT_CONFLICT/);
  await assert.rejects(ipc(page, 'ai.applyPreset', applyParams(entry, presets.noChanges, gemini)), /NO_CHANGES/);
  assert.deepEqual(await draft(page, entry.id), entry);
  assert.deepEqual(await history(page, entry.id), versions);
  await assertUsage(page, 2, 3);
}

async function requestWhole(app, page, entry, preset) {
  const versions = await history(page, entry.id);
  const panel = await choosePreset(page, preset);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 760));
  await page.waitForFunction(() => innerWidth <= 560);
  await setTheme(page, 'dark');
  await activate(page, '글 전체에 적용', panel);
  const comparison = heading(page, '프리셋 변경 제안');
  await comparison.waitFor();
  const pending = await waitForSaved(page, entry.id, { proposals: 1 });
  const [proposal] = pending.presetProposals;
  const targets = [`# ${fixture.title}`, fixture.verbatim, fixture.explanation].map((value) => byText(entry, value));
  assert.equal(proposal.blockId, null);
  assert.equal(proposal.provider, gemini.provider);
  assert.equal(proposal.model, gemini.model);
  assert.deepEqual(proposal.changes.map(({ blockId }) => blockId), targets.map(({ id }) => id));
  assert.deepEqual({ ...pending, presetProposals: [] }, entry);
  assert.deepEqual(await history(page, entry.id), versions);
  const comparedBlock = label(page, '변경된 블록');
  await selectBlockOption(page, comparedBlock, targets.length - 1);
  assert.equal((await label(page, '블록 원문').textContent()).trim(), fixture.explanation);
  assert.equal((await label(page, '프리셋 적용안').textContent()).trim(), fixture.whole.explanation);
  await capture(page, comparison, 'fixture-preset-application-whole-narrow-dark.png');
  await assertUsage(page, 2, 4);

  await ipc(page, 'archivePreset', { id: preset.id, archived: true });
  assert.deepEqual(await draft(page, entry.id), pending);
  return pending;
}

async function verifyRestartAndAccept(page, pending, originalRequest, originalNote) {
  await memo(page).waitFor();
  assert.deepEqual(await ipc(page, 'readNote', { noteId }), originalNote);
  assert.deepEqual(await ipc(page, 'getRequest', { noteId }), originalRequest);
  await activate(page, '저장된 초안');
  await page.getByRole('list', { name: '저장된 초안 목록', exact: true })
    .getByRole('button', { name: /OpenAI · fixture-openai-preset/ }).press('Enter');
  await draftEditor(page).waitFor();
  assert.deepEqual(await draft(page, pending.id), pending);
  const panel = presetPanel(page);
  const summary = panel.locator(':scope > summary');
  assert.equal(await summary.textContent(), '프리셋 변경 · 제안 1개');
  if (!await panel.evaluate((element) => element.open)) await summary.press('Enter');
  const picker = label(panel, '수정용 프리셋');
  await picker.waitFor();
  assert.equal(await picker.locator('option').filter({ hasText: fixture.target.name }).count(), 0);
  const details = panel.locator('details.preset-change-record');
  await details.locator('summary').press('Enter');
  await text(details, masked(fixture.target.rules)).waitFor();
  await text(details, fixture.articleType).waitFor();
  await activate(page, '프리셋 변경 수락');
  await text(page, '프리셋 변경을 초안에 저장했어요.').waitFor();

  const accepted = await draft(page, pending.id);
  const [{ id, baseRevision, changes, ...metadata }] = pending.presetProposals;
  assert.equal(accepted.revision, baseRevision + 1);
  assert.deepEqual(accepted.presetChange, metadata);
  assert.deepEqual(accepted.presetProposals, []);
  assert.deepEqual(accepted.writingContext, pending.writingContext);
  assert.deepEqual(accepted.generation, pending.generation);
  const record = page.locator('details.preset-change-record');
  await text(record, '이 버전의 프리셋 변경').press('Enter');
  await text(record, `${fixture.target.name} · v${metadata.presetVersion}`).waitFor();
  const expectedBlocks = pending.blocks.map((block) => {
    const change = changes.find(({ blockId }) => blockId === block.id);
    return change ? { ...block, text: change.after } : block;
  });
  assert.deepEqual(accepted.blocks, expectedBlocks);
  assert.equal(accepted.markdown, expectedBlocks.map(({ text }) => text).join(''));
  assert.ok(byText(accepted, fixture.locked).locked);
  assert.ok(byText(accepted, fixture.code) && byText(accepted, fixture.image));
  assert.ok(accepted.markdown.includes(fixture.verbatim));
  assert.ok(!accepted.markdown.includes(fixture.excluded));
  assert.deepEqual(await ipc(page, 'getRequest', { noteId }), originalRequest);
  assert.ok((await ipc(page, 'listPresets')).find(({ id }) => id === originalRequest.presetId).isDefault);
  const [latest] = await history(page, accepted.id);
  assert.equal(latest.reason, 'accept');
  assert.deepEqual((await ipc(page, 'drafts.version', { id: accepted.id, revision: latest.revision })).presetChange, metadata);
  assert.equal((await ipc(page, 'drafts.version', { id: accepted.id, revision: baseRevision })).markdown, pending.markdown);
  await assert.rejects(ipc(page, 'drafts.acceptPreset', {
    id: accepted.id, proposalId: id, expectedRevision: accepted.revision,
  }), /NOT_FOUND/);
  await assertUsage(page, 2, 4);
  return accepted;
}

async function verifyLatestExclusion(page, accepted, saved, preset) {
  const { noteId, revision, mustInclude, exclude, instructions, presetId, presetVersion, articleType, constraints } = saved;
  const sentence = fixture.whole.explanation.split('. ')[1];
  const selected = byText(accepted, fixture.whole.explanation);
  const updated = await ipc(page, 'saveRequest', {
    noteId, expectedRevision: revision, mustInclude, exclude, instructions, presetId, presetVersion, articleType,
    constraints: [...constraints, { id: 'new-exclusion', kind: 'exclude', range: null, text: sentence }],
  });
  await assert.rejects(ipc(page, 'ai.applyPreset', applyParams(accepted, preset, gemini, selected.id, revision)), /CONFLICT/);
  await assert.rejects(ipc(page, 'ai.applyPreset', applyParams(accepted, preset, gemini, selected.id, updated.revision)), /CONSTRAINT_CONFLICT/);
  assert.deepEqual(await draft(page, accepted.id), accepted);
  await assertUsage(page, 2, 4);
}

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-preset-application-e2e-'));
  let app;
  try {
    const { profile, launch } = await prepareFixture(directory);
    await fs.mkdir(shots, { recursive: true });
    app = await launch();
    let page = await openWindow(app, profile);
    await setTheme(page, 'light');
    const originalNote = await writeNote(page);
    const { presets, saved } = await prepareSettings(page);
    const entry = await generateAndLock(page);
    await verifySingleAndCancel(page, entry, presets);
    await setProvider(page, gemini);
    await verifyRejectedResponses(page, entry, presets);
    const pending = await requestWhole(app, page, entry, presets.target);
    await app.close();
    app = await launch();
    page = await openWindow(app, profile);
    const accepted = await verifyRestartAndAccept(page, pending, saved, originalNote);
    await verifyLatestExclusion(page, accepted, saved, presets.noChanges);
    console.log('복제 패키지에서 문단·전체 프리셋 변경 비교, 수락·취소, 작성 조건, 양 제공자 합성 사용량과 재실행 검증 통과');
  } catch (error) {
    const page = app?.windows()[0];
    if (page) console.error(await page.locator('body').ariaSnapshot({ timeout: 2_000 }).catch(() => '창이 닫혔습니다.'));
    throw error;
  } finally {
    await app?.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
