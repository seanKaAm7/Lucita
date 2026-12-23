const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { root, appBundle, launch, openWindow, setTheme, captureWithoutOverflow } = require('./ai-app-fixture.cjs');

const model = 'review-fixture';
const original = '나는 로컬에서 합성 기록 두 건을 읽었다.';
const experience = '나는 샘플을 새 프로젝트에도 적용했다.';
const technical = 'SQLite는 트랜잭션으로 여러 쓰기를 묶을 수 있다.';
const opinion = '이 예제는 학습 내용을 다시 읽기 쉽게 정리했다고 생각한다.';
const example = '설명용 예시로 기록 세 건이 있다고 가정한다.';
const generalQuote = '새 프로젝트를 조사할 계획을 적었다.';
const note = [original, generalQuote, technical].join('\n\n');
const markdown = ['# 학습 기록 저장 실습', original, experience, technical, opinion, example].join('\n\n') + '\n';
const changed = '편집 중 한국어로 더한 새 문장입니다.';
const shots = path.join(root, '.devlog-local/e2e/review');

function seedProfile(profile) {
  const setup = [
    'import json, sqlite3, sys',
    'from contextlib import closing',
    'sys.path.insert(0, sys.argv[1])',
    'import article_output, drafts, main, writing',
    'fixture = json.load(sys.stdin)',
    'markdown, generation = article_output.parse(json.dumps(fixture["article"]), fixture["note"], [])',
    'with closing(sqlite3.connect(sys.argv[2])) as db:',
    '    main.initialize_database(db)',
    '    note = main.invoke(db, "library.save", {"noteId": "legacy", "text": fixture["note"], "expectedRevision": 0})',
    '    with db:',
    '        snapshot = writing.snapshot_request(db, note["id"], note["revision"], 0)["snapshotId"]',
    '        draft_id = drafts.create(db, note["id"], snapshot, "openai", fixture["model"], markdown, generation=generation)',
    '    print(json.dumps(drafts.get_draft(db, draft_id), ensure_ascii=False))',
  ].join('\n');
  const claim = (text, kind, quote = null) => ({ text, kind, source: quote ? 'note' : null, quote });
  const article = {
    title: '학습 기록 저장 실습', articleType: 'TIL', tags: ['SQLite'], markdown,
    claims: [claim(original, 'user_fact', original), claim(experience, 'user_fact', generalQuote),
      claim(technical, 'technical_fact', technical), claim(opinion, 'opinion'), claim(example, 'illustrative_example')],
  };
  const draft = JSON.parse(execFileSync('python3', ['-c', setup, path.join(root, 'engine'), path.join(profile, 'devlog.sqlite3')], {
    input: JSON.stringify({ note, model, article }), encoding: 'utf8', timeout: 10_000,
  }));
  assert.deepEqual(draft.generation.claims.map(({ status }) => status), ['matched', 'matched', 'matched', 'unverified', 'unverified']);
  assert.equal(draft.markdown, markdown);
  return draft;
}

const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const reviewPanel = (page) => page.locator('details.draft-review');
const editor = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });
const blockEditor = (page) => page.getByRole('textbox', { name: '블록 Markdown 원문', exact: true });
const reviewItem = (page, id, status) => reviewPanel(page).locator(`[data-review-claim-id="${id}"][data-review-status="${status}"]`);

async function activate(page, control) {
  await control.waitFor();
  await control.focus();
  assert.ok(await control.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Enter');
}

async function openReview(page) {
  await activate(page, button(page, '저장된 초안'));
  const list = page.getByRole('list', { name: '저장된 초안 목록', exact: true });
  await activate(page, button(list, /review-fixture/));
  await editor(page).waitFor();
  await activate(page, reviewPanel(page).locator('summary').filter({ hasText: '근거 검수' }));
}

function inspect(page, draft) {
  const { id, revision: expectedRevision } = draft;
  return page.evaluate((params) => window.devlog.drafts.review(params), { id, expectedRevision });
}

async function verifyStatuses(page, draft, experienceStatus = 'needs_confirmation', issues = []) {
  const expected = ['original', experienceStatus, 'needs_source', 'opinion', 'example'];
  for (const [index, status] of expected.entries()) {
    await reviewItem(page, draft.generation.claims[index].id, status).waitFor();
  }
  const result = await inspect(page, draft);
  assert.equal(result.revision, draft.revision);
  assert.equal(result.blocked, true);
  await reviewPanel(page).getByText(/검수 보류/).waitFor();
  assert.deepEqual(result.issues, issues);
  assert.deepEqual(result.claims.map(({ status }) => status), expected);
  const sourceNeeded = result.claims.find(({ kind }) => kind === 'technical_fact');
  assert.equal(sourceNeeded.severity, 'BLOCKER');
  assert.deepEqual(sourceNeeded.blockIds, [draft.blocks.find(({ text }) => text.trim() === technical).id]);
}

async function run() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-review-e2e-'));
  let app;
  try {
    const draft = seedProfile(profile);
    if (process.argv.includes('--check-fixture')) {
      console.log('합성 검수 초안과 원문 인용 fixture 생성 검증 통과');
      return;
    }
    const experienceId = draft.generation.claims[1].id;
    await fs.mkdir(shots, { recursive: true });
    app = await launch(appBundle, profile);
    let page = await openWindow(app, profile);
    await setTheme(page, 'light');
    await openReview(page);
    await verifyStatuses(page, draft);
    const waiting = () => reviewItem(page, experienceId, 'needs_confirmation');
    const confirmed = () => reviewItem(page, experienceId, 'confirmed');
    await waiting().getByText(generalQuote, { exact: true }).waitFor();
    await reviewPanel(page).locator('summary').scrollIntoViewIfNeeded();
    await captureWithoutOverflow(page, 'fixture-review-light.png', shots);
    await activate(page, button(waiting(), '본문에서 보기'));
    await blockEditor(page).waitFor();
    assert.ok(await blockEditor(page).evaluate((element) => element === document.activeElement));
    assert.equal((await blockEditor(page).inputValue()).trim(), experience);
    await activate(page, button(waiting(), '내 경험으로 확인'));
    await verifyStatuses(page, draft, 'confirmed');

    await app.close();
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 760));
    await page.waitForFunction(() => innerWidth <= 560);
    await setTheme(page, 'dark');
    await openReview(page);
    await verifyStatuses(page, draft, 'confirmed');
    await reviewPanel(page).locator('summary').scrollIntoViewIfNeeded();
    await captureWithoutOverflow(page, 'fixture-review-narrow-dark.png', shots);
    await activate(page, button(confirmed(), '확인 취소'));
    await verifyStatuses(page, draft);
    await activate(page, button(waiting(), '내 경험으로 확인'));
    await verifyStatuses(page, draft, 'confirmed');

    await editor(page).focus();
    await editor(page).evaluate((element) => element.setSelectionRange(element.value.length, element.value.length));
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(changed);
    assert.equal(await editor(page).inputValue(), `${markdown}\n${changed}`);
    await reviewPanel(page).getByText('편집 내용을 저장하면 근거를 다시 확인할 수 있어요.', { exact: true }).waitFor();
    assert.equal(await confirmed().count(), 0);
    await page.keyboard.press('Meta+S');
    await page.waitForFunction(async ({ id, revision }) => (await window.devlog.drafts.get({ id })).revision === revision, {
      id: draft.id, revision: draft.revision + 1,
    });
    const edited = await page.evaluate((id) => window.devlog.drafts.get({ id }), draft.id);
    assert.equal(edited.markdown, `${markdown}\n${changed}`);
    assert.deepEqual(edited.generation, draft.generation);
    await verifyStatuses(page, edited, 'needs_confirmation', ['body_changed']);
    await reviewPanel(page).getByText(/^본문이 바뀌었어요\./).waitFor();
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), []);
    assert.equal(await page.evaluate(async () => (await window.devlog.readNote({ noteId: 'legacy' })).text), note);
    console.log('원본 arm64 앱의 주장 판정, 키보드 본문 이동, 경험 확인과 재시작·철회, 한글 편집 후 재검수 통과');
  } catch (error) {
    const page = app?.windows()[0];
    if (page && !page.isClosed()) {
      console.error(await page.locator('body').ariaSnapshot({ timeout: 2_000 }).catch(() => '검수 창이 닫혔습니다.'));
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
