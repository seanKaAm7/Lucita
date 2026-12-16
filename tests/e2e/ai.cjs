const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { rules: styleRules, revisedRules, examples: styleExamples } = require('./style-fixture.json');
const generationFixture = require('./generation-fixture.json');
const presetFixture = generationFixture.writing;

const root = path.resolve(__dirname, '../..');
const appBundle = path.join(root, 'release/mac-arm64/DevLog Agent.app');
const executable = 'Contents/MacOS/DevLog Agent';
const engine = 'Contents/Resources/engine/devlog-engine';
const shots = path.join(root, 'docs/design-review/ai');
const styleShots = path.join(root, 'docs/design-review/style');
const generationShots = path.join(root, 'docs/design-review/generation');
const sourceNoteId = 'legacy';
const sourceNote = '리스트 복사 실험\n바깥 리스트를 복사한 뒤 중첩 리스트를 바꿔 결과를 비교했다.';
const originalParagraph = '저장한 초안에 중첩 리스트 비교 내용을 덧붙였다.';
const editedParagraph = '블록 편집에서 중첩 리스트의 비교 결과를 명확히 적었다.';
const editedMarkdown = [
  '# 얕은 복사 기록', '', originalParagraph, '',
  '```python', 'outer = [[1]]', 'cloned = outer.copy()', '```', '',
  '![합성 그림](fixture.png)', '', '> 실제 실험 기록과 별도로 둔 참고.', '',
].join('\n');
const expectedBlockMarkdown = editedMarkdown.replace(originalParagraph, editedParagraph);
const rejectedRewrite = { instruction: '비교 결과를 짧게 줄여 주세요.', response: '비교 결과를 짧게 기록했다.' };
const acceptedRewrite = {
  instruction: '두 리스트가 무엇을 공유하는지 명확히 써 주세요.',
  response: '얕게 복사한 두 리스트는 요소로 들어 있는 리스트를 공유한다.',
};
const previewAddendum = [
  '', '## 복사 결과 미리보기', '', '아직 저장하지 않은 합성 문단입니다.', '',
  '- 바깥 리스트를 복사한다.', '- **중첩 리스트**를 바꾼다.', '',
  '| 항목 | 결과 |', '| --- | --- |', '| 중첩 리스트 | 공유됨 |', '',
  '[외부 참고 링크](https://preview-fixture.invalid/reference)', '',
  '![외부 합성 그림](https://preview-fixture.invalid/image.png)', '',
  '<mark data-preview-fixture="html">합성 원시 HTML</mark>', '',
].join('\n');

const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, value) => page.getByText(value, { exact: true });
const draftEditor = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });
const savedDraftList = (page) => page.getByRole('list', { name: '저장된 초안 목록' });
const articleType = (page) => page.getByRole('combobox', { name: '글 유형', exact: true });

function launch(bundle, profile, fixture = false) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'DEVLOG_AI_E2E_ENGINE_SOURCE'].includes(name)));
  return _electron.launch({
    executablePath: path.join(bundle, executable),
    args: [`--user-data-dir=${profile}`, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    env: fixture ? { ...inherited, DEVLOG_AI_E2E_ENGINE_SOURCE: path.join(root, 'engine') } : inherited,
    timeout: 30_000,
  });
}

async function openWindow(app, profile) {
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await fs.realpath(profile));
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  return page;
}

async function verifyPackagedIPC(directory) {
  const profile = path.join(directory, 'packaged-profile');
  let app = await launch(appBundle, profile);
  try {
    let page = await openWindow(app, profile);
    const initial = await page.evaluate(async () => {
      const settings = await window.devlog.ai.settings();
      // 키 상태는 자료로 남기지 않는다.
      return { ids: settings.providers.map(({ id }) => id).sort(), selection: settings.selection,
        hasBooleanStatus: settings.providers.every(({ hasKey }) => typeof hasKey === 'boolean') };
    });
    assert.deepEqual(initial, { ids: ['gemini', 'openai'], selection: null, hasBooleanStatus: true });
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), []);
    assert.deepEqual(await listDrafts(page), []);
    await assert.rejects(page.evaluate(() => window.devlog.drafts.versions({ id: 'fixture-missing' })), /NOT_FOUND/);
    const selection = { provider: 'gemini', model: 'fixture-manual-model' };
    assert.deepEqual(await page.evaluate((target) => window.devlog.ai.select(target), selection), selection);
    await assert.rejects(page.evaluate(() => window.devlog.ai.select({ provider: 'gemini', model: '' })), /INVALID_PARAMS/);
    await verifyStyleSaveAndCancel(app, page);

    await app.close();
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    assert.deepEqual(await page.evaluate(async () => (await window.devlog.ai.settings()).selection), selection);
    await verifyStyleRestoreAndReset(page);
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), []);
  } finally {
    await app.close();
  }
  console.log('원본 패키지 AI 설정·사용량과 개인 문체 편집·취소·재실행·복원·초기화 검증 통과');
}

async function openSettings(page, keyboard = false) {
  const settings = button(page, 'AI 설정');
  if (keyboard) {
    await settings.focus();
    await page.keyboard.press('Enter');
  } else {
    await settings.click();
  }
  await page.getByRole('heading', { name: 'AI 설정', exact: true }).waitFor();
  await page.getByLabel('제공자', { exact: true }).waitFor();
}

async function saveKey(page, action, key) {
  const input = page.getByLabel('API 키', { exact: true });
  assert.equal(await input.getAttribute('type'), 'password');
  await input.fill(key);
  await button(page, action).click();
  await text(page, 'API 키를 키체인에 저장했어요.').waitFor();
  assert.equal(await input.inputValue(), '');
}

async function checkConnection(page, models) {
  await button(page, '연결 확인').click();
  await text(page, `키 인증에 성공했어요. 모델 ${models.length}개를 조회했어요.`).waitFor();
  assert.deepEqual(await page.locator('datalist option').evaluateAll((options) => options.map(({ value }) => value)), models);
}

async function saveModel(page, model) {
  await page.getByLabel('모델', { exact: true }).fill(model);
  await button(page, '모델 저장').click();
  await text(page, '초안 생성에 사용할 모델을 저장했어요.').waitFor();
}

async function setTheme(page, mode) {
  await page.getByLabel('외관', { exact: true }).selectOption(mode);
  await page.waitForFunction((value) => getComputedStyle(document.documentElement).colorScheme === value, mode);
}

async function captureWithoutOverflow(page, filename, directory = shots) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${filename}에서 문서가 창 너비를 넘습니다.`);
  await page.screenshot({ path: path.join(directory, filename) });
}

const styleField = (page) => page.getByRole('textbox', { name: '문체 규칙', exact: true });
const exampleField = (page, number) => page.getByRole('textbox', { name: `문체 예시 ${number}`, exact: true });
const styleState = (page) => page.evaluate(() => window.devlog.style.get({}));

async function openStyle(page) {
  await button(page, '문체 설정').press('Enter');
  await page.waitForFunction(() => document.activeElement?.textContent === '개인 문체');
  await styleField(page).waitFor();
}

async function closeStyle(page, name) {
  await page.getByRole('button', { name, exact: true, disabled: false }).press('Enter');
  await page.waitForFunction(() => document.activeElement?.textContent === '문체 설정');
}

async function enterStyle(page) {
  const rules = styleField(page);
  await rules.fill('');
  await rules.focus();
  await page.keyboard.insertText(styleRules);
  assert.equal(await rules.inputValue(), styleRules);
  for (const [index, example] of styleExamples.entries()) {
    await button(page, '예시 추가').press('Enter');
    await exampleField(page, index + 1).fill(example);
  }
}

async function verifyStyleSaveAndCancel(app, page) {
  await fs.mkdir(styleShots, { recursive: true });
  await setTheme(page, 'light');
  await openStyle(page);
  assert.deepEqual(await styleState(page), { version: 0, rules: '', examples: [] });
  await button(page, '기본 제안 불러오기').press('Enter');
  assert.match(await styleField(page).inputValue(), /전문 용어/);
  await enterStyle(page);
  await page.getByRole('heading', { name: '개인 문체', exact: true }).scrollIntoViewIfNeeded();
  await captureWithoutOverflow(page, 'fixture-style-light.png', styleShots);
  await closeStyle(page, '문체 저장');
  const first = { version: 1, rules: styleRules, examples: styleExamples };
  assert.deepEqual(await styleState(page), first);

  await setTheme(page, 'dark');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
  await page.waitForFunction(() => innerWidth <= 560);
  await openStyle(page);
  await captureWithoutOverflow(page, 'fixture-style-narrow-dark.png', styleShots);
  await styleField(page).fill('취소할 합성 문체 규칙');
  await button(page, '예시 2 삭제').press('Enter');
  await closeStyle(page, '취소');
  assert.deepEqual(await styleState(page), first);

  await openStyle(page);
  await button(page, '예시 2 삭제').press('Enter');
  await closeStyle(page, '문체 저장');
  assert.deepEqual(await styleState(page), { ...first, version: 2, examples: styleExamples.slice(0, 1) });
}

async function verifyStyleRestoreAndReset(page) {
  await openStyle(page);
  assert.equal(await styleField(page).inputValue(), styleRules);
  assert.equal(await exampleField(page, 1).inputValue(), styleExamples[0]);
  assert.equal(await exampleField(page, 2).count(), 0);
  const second = { version: 2, rules: styleRules, examples: styleExamples.slice(0, 1) };
  const history = page.getByRole('combobox', { name: '문체 이력', exact: true });
  await history.selectOption('1');
  await page.getByRole('button', { name: '이 버전 불러오기', exact: true, disabled: false }).press('Enter');
  assert.equal(await exampleField(page, 2).inputValue(), styleExamples[1]);
  assert.deepEqual(await styleState(page), second);
  await closeStyle(page, '문체 저장');
  assert.deepEqual(await styleState(page), { version: 3, rules: styleRules, examples: styleExamples });

  await openStyle(page);
  await button(page, '초기화').press('Enter');
  assert.equal(await styleField(page).inputValue(), '');
  assert.equal(await exampleField(page, 1).count(), 0);
  await closeStyle(page, '문체 저장');
  assert.deepEqual(await styleState(page), { version: 4, rules: '', examples: [] });
  assert.deepEqual(await page.evaluate(() => window.devlog.style.versions({})), [4, 3, 2, 1, 0]);
  assert.deepEqual(await page.evaluate(() => window.devlog.style.get({ version: 2 })), second);
}

function listDrafts(page, noteId = sourceNoteId) {
  return page.evaluate((id) => window.devlog.drafts.list({ noteId: id }), noteId);
}

function readDraft(page, id) {
  return page.evaluate((draftId) => window.devlog.drafts.get({ id: draftId }), id);
}

function listDraftVersions(page, id) {
  return page.evaluate((draftId) => window.devlog.drafts.versions({ id: draftId }), id);
}

function readDraftVersion(page, id, revision) {
  return page.evaluate((params) => window.devlog.drafts.version(params), { id, revision });
}

async function listProviderDraft(page, provider, model) {
  const rows = await listDrafts(page);
  const matches = rows.filter((row) => row.provider === provider && row.model === model);
  assert.equal(matches.length, 1);
  const full = await readDraft(page, matches[0].id);
  assert.equal(full.id, matches[0].id);
  assert.equal(full.noteId, sourceNoteId);
  assert.equal(full.revision, 1);
  assert.equal(matches[0].revision, 1);
  assert.equal(full.provider, provider);
  assert.equal(full.model, model);
  assert.ok(Number.isInteger(full.createdAt));
  assert.equal(full.updatedAt, full.createdAt);
  assert.ok(full.snapshotId);
  assert.equal(full.markdown, generationFixture.markdown);
  assert.equal(full.blocks.map(({ text }) => text).join(''), full.markdown);
  assert.deepEqual(full.proposals, []);
  const expected = generationFixture[provider];
  const { claims, ...metadata } = full.generation;
  assert.deepEqual(metadata, { articleType: expected.articleType, title: expected.title, tags: expected.tags });
  assert.equal(claims.length, 2);
  assert.ok(claims.every(({ id }) => typeof id === 'string' && id.length > 0));
  assert.equal(new Set(claims.map(({ id }) => id)).size, claims.length);
  assert.deepEqual(claims.map(({ id, ...claim }) => claim), [
    { ...expected.claims[0], status: 'matched' },
    { ...expected.claims[1], source: null, quote: null, status: 'unverified' },
  ]);
  assert.deepEqual(full.writingContext, {
    articleType: provider === 'openai' ? null : expected.articleType,
    presetArticleType: generationFixture.openai.articleType,
    presetName: presetFixture.presetName,
    presetVersion: 1,
    presetRules: presetFixture.presetRules,
    styleVersion: provider === 'openai' ? 1 : 2,
  });
  return full;
}

async function verifyGenerationUI(app, page, draft, { mode, width, height }) {
  const editor = draftEditor(page);
  const before = await editor.evaluate((field) => ({
    markdown: field.value, selection: [field.selectionStart, field.selectionEnd],
  }));
  const usage = await page.evaluate(() => window.devlog.ai.usage());
  const versions = await listDraftVersions(page, draft.id);
  const previousSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  const previousMode = await page.getByLabel('외관', { exact: true }).inputValue();
  const details = page.locator('details.draft-generation');
  const summary = details.locator(':scope > summary');
  const heading = details.getByRole('heading', { name: '주장과 근거', exact: true });
  assert.equal(await summary.innerText(), '생성 정보');
  assert.equal(await heading.isVisible(), false);

  await setTheme(page, mode);
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [width, height]);
  await page.waitForFunction((w) => w === 560 ? innerWidth <= w : innerWidth > 560, width);
  await summary.press('Enter');
  await heading.waitFor();
  await text(details, draft.generation.title).waitFor();
  await text(details, draft.generation.articleType).waitFor();
  await text(details, draft.generation.tags.join(', ')).waitFor();
  const claims = details.locator('[data-claim-id]');
  assert.equal(await claims.count(), draft.generation.claims.length);
  for (const [index, claim] of draft.generation.claims.entries()) {
    await text(claims.nth(index), claim.text).waitFor();
    await text(claims.nth(index), claim.status === 'matched' ? '인용 일치' : '근거 확인 필요').waitFor();
    if (claim.quote) await text(claims.nth(index), claim.quote).waitFor();
  }
  const current = draft.generation.claims[0];
  await text(claims.first(), current.source === 'note' ? '원본 메모'
    : `생성에 사용한 첨부 ${current.source.split(':')[1]}`).waitFor();
  if (draft.provider === 'gemini') {
    assert.equal(await text(details, generationFixture.gemini.claims[1].quote).count(), 0);
  }
  const context = details.locator('.generation-writing');
  const contextSummary = context.locator('summary');
  assert.equal(await contextSummary.innerText(), '적용한 작성 설정');
  await contextSummary.press('Enter');
  const { articleType: override, presetArticleType, presetName, presetVersion, presetRules, styleVersion } = draft.writingContext;
  await text(context, `${presetName} · v${presetVersion}`).waitFor();
  await text(context, override ? `이 글에서 지정 · ${override}` : `프리셋에서 지정 · ${presetArticleType}`).waitFor();
  await text(context, `v${styleVersion}`).waitFor();
  await text(context, presetRules).waitFor();
  await context.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await captureWithoutOverflow(page, `fixture-writing-context-${mode}.png`, generationShots);
  await contextSummary.press('Enter');
  await summary.scrollIntoViewIfNeeded();
  await captureWithoutOverflow(page, `fixture-generation-${draft.provider}-${mode}.png`, generationShots);
  await summary.press('Enter');
  await heading.waitFor({ state: 'hidden' });
  assert.deepEqual(await editor.evaluate((field) => ({
    markdown: field.value, selection: [field.selectionStart, field.selectionEnd],
  })), before);
  assert.deepEqual(await readDraft(page, draft.id), draft);
  assert.deepEqual(await listDraftVersions(page, draft.id), versions);
  assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), usage);
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), previousSize);
  if (mode !== previousMode) await setTheme(page, previousMode);
}

async function generate(page, label, model, withAttachments = false) {
  const disclosure = withAttachments
    ? '저장한 메모와 작성 조건, 개인 문체 규칙과 예시, 본문·참고로 지정한 텍스트·코드 2개를'
    : '저장한 메모와 작성 조건, 개인 문체 규칙과 예시를';
  await text(page, `${disclosure} ${label} · ${model}에 전송합니다.`).waitFor();
  await button(page, 'AI 초안 만들기').click();
  await page.getByRole('heading', { name: 'AI 초안', exact: true }).waitFor();
  assert.match(await draftEditor(page).inputValue(), /합성 초안입니다/);
}

async function addGenerationAttachments(page) {
  const region = page.getByRole('region', { name: '첨부 자료', exact: true });
  await region.drop({ files: [
    { name: '합성 본문.txt', mimeType: 'text/plain', buffer: Buffer.from('본문에 사용할 합성 자료\n') },
    { name: '합성 참고.py', mimeType: 'text/plain', buffer: Buffer.from('sample = [1, 2]\n') },
    { name: '합성 제외.txt', mimeType: 'text/plain', buffer: Buffer.from('전송에서 제외할 합성 텍스트\n') },
    { name: '합성 그림.png', mimeType: 'image/png', buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGOwbiiHIwacHAAVGg5ZnDNNjgAAAABJRU5ErkJggg==', 'base64') },
  ] });
  await text(region, '파일 4개를 첨부했어요.').waitFor();
  const codeItem = region.locator('details').filter({ hasText: '합성 참고.py' });
  await codeItem.locator('summary').press('Enter');
  await button(codeItem, '첨부 미리보기').press('Enter');
  const codePreview = codeItem.getByLabel('첨부 원문 미리보기', { exact: true });
  await codePreview.waitFor();
  assert.equal(await codePreview.textContent(), 'sample = [1, 2]\n');
  await codeItem.locator('summary').press('Enter');

  for (const [name, purpose, placement] of [
    ['합성 본문.txt', 'body', '첫 번째 예제 아래'], ['합성 제외.txt', 'excluded', ''],
  ]) {
    const item = region.locator('details').filter({ hasText: name });
    await item.locator('summary').press('Enter');
    await item.getByLabel('용도', { exact: true }).selectOption(purpose);
    await item.getByLabel('배치 요청', { exact: true }).fill(placement);
    await button(item, '첨부 설정 저장').press('Enter');
    await text(region, '첨부 설정을 저장했어요.').waitFor();
    await item.locator('summary').press('Enter');
  }
}

async function openSavedDrafts(page) {
  await button(page, '저장된 초안').click();
  await page.getByRole('heading', { name: '저장된 초안', exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === '저장된 초안');
}

async function chooseDraft(page, label) {
  await savedDraftList(page).getByRole('button', { name: label }).click();
  await draftEditor(page).waitFor();
}

async function selectDraftBlock(page, label) {
  const blocks = page.getByLabel('편집할 블록', { exact: true });
  if (!await blocks.isVisible()) await button(page, '블록 편집').press('Enter');
  const option = blocks.locator('option').filter({ hasText: label });
  assert.equal(await option.count(), 1);
  await blocks.selectOption(await option.getAttribute('value'));
  return page.getByRole('textbox', { name: '블록 Markdown 원문', exact: true });
}

function assertDraftChange(before, after, markdown) {
  const { blocks: originalBlocks, ...originalFields } = before;
  const { blocks, ...fields } = after;
  assert.ok(originalBlocks.length > 0);
  assert.deepEqual(fields, { ...originalFields, revision: before.revision + 1, markdown, updatedAt: after.updatedAt });
  assert.ok(after.updatedAt >= before.updatedAt);
  assert.equal(blocks.map(({ text }) => text).join(''), markdown);
}

async function editStoredBlock(page, before) {
  const block = await selectDraftBlock(page, '문단');
  const blockMarkdown = await block.inputValue();
  assert.ok(blockMarkdown.includes(originalParagraph));
  await block.fill(blockMarkdown.replace(originalParagraph, editedParagraph));
  assert.deepEqual(await readDraft(page, before.id), before);
  await setTheme(page, 'light');
  await captureWithoutOverflow(page, 'fixture-draft-block-light.png');
  await block.press('Meta+S');
  await text(page, '초안이 로컬에 저장됨').waitFor();

  const saved = await readDraft(page, before.id);
  assertDraftChange(before, saved, expectedBlockMarkdown);
  assert.deepEqual(saved.blocks, before.blocks.map((entry) => entry.type === 'paragraph'
    ? { ...entry, text: entry.text.replace(originalParagraph, editedParagraph) } : entry));
  await button(page, 'Markdown 편집').press('Enter');
  assert.equal(await draftEditor(page).inputValue(), expectedBlockMarkdown);
  await setTheme(page, 'dark');
  return saved;
}

async function editStoredDraft(page, openai, gemini) {
  await openSavedDrafts(page);
  const list = savedDraftList(page);
  await list.waitFor();
  assert.equal(await list.getByRole('button').count(), 2);
  assert.match(await list.getByRole('button').first().innerText(), /Gemini · fixture-gemini/);
  await setTheme(page, 'light');
  await captureWithoutOverflow(page, 'fixture-draft-list-light.png');
  await setTheme(page, 'dark');
  await chooseDraft(page, /OpenAI · fixture-text/);
  assert.equal(await draftEditor(page).inputValue(), openai.markdown);
  await draftEditor(page).fill(editedMarkdown);

  // 명시적으로 저장하기 전에는 DB 원본이 그대로 유지된다.
  assert.deepEqual(await readDraft(page, openai.id), openai);
  await button(page, '저장된 초안').click();
  await text(page, '초안을 저장하거나 변경을 취소해 주세요.').waitFor();
  assert.equal(await draftEditor(page).inputValue(), editedMarkdown);

  await button(page, '초안 저장').click();
  await text(page, '초안이 로컬에 저장됨').waitFor();
  const after = await readDraft(page, openai.id);
  assertDraftChange(openai, after, editedMarkdown);
  assert.deepEqual(await readDraft(page, gemini.id), gemini);

  await assert.rejects(page.evaluate((id) => window.devlog.drafts.save({
    id, expectedRevision: 1, markdown: '경합으로 보존되지 않아야 할 합성 편집',
  }), openai.id), /CONFLICT/);
  assert.deepEqual(await readDraft(page, openai.id), after);
  return editStoredBlock(page, after);
}

async function lockHeading(page, before) {
  await selectDraftBlock(page, '제목');
  await button(page, '블록 고정').press('Enter');
  await button(page, '블록 고정 해제').waitFor();
  const locked = await readDraft(page, before.id);
  assertDraftChange(before, locked, before.markdown);
  assert.deepEqual(locked.blocks, before.blocks.map((entry) => entry.type === 'heading'
    ? { ...entry, locked: true } : entry));
  return locked;
}

async function unlockHeading(page, before) {
  await selectDraftBlock(page, '제목');
  await button(page, '블록 고정 해제').press('Enter');
  await button(page, '블록 고정').waitFor();
  const unlocked = await readDraft(page, before.id);
  assertDraftChange(before, unlocked, before.markdown);
  assert.deepEqual(unlocked.blocks, before.blocks.map((entry) => entry.type === 'heading'
    ? { ...entry, locked: false } : entry));
  return unlocked;
}

async function openRewrite(page, rewrite) {
  await button(page, 'AI로 수정').press('Enter');
  await text(page, '선택한 블록, 수정 요청과 초안에 고정된 작성 조건을 OpenAI · fixture-text에 전송합니다.').waitFor();
  const instruction = page.getByLabel('수정 요청', { exact: true });
  await page.waitForFunction(() => document.activeElement?.id === 'rewrite-instruction');
  await instruction.fill(rewrite.instruction);
  await page.getByRole('button', { name: '수정안 요청', exact: true, disabled: false }).press('Enter');
  const proposal = page.getByRole('region', { name: 'AI 수정 제안', exact: true });
  await proposal.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === 'AI 수정 제안');
  assert.equal((await proposal.getByLabel('원문', { exact: true }).textContent()).trimEnd(), editedParagraph);
  assert.equal((await proposal.getByLabel('수정안', { exact: true }).textContent()).trimEnd(), rewrite.response);
  await proposal.scrollIntoViewIfNeeded();
  return proposal;
}

async function assertOpenAIUsage(page, requests) {
  const rows = await page.evaluate(() => window.devlog.ai.usage());
  assert.deepEqual(rows.find(({ provider }) => provider === 'openai'), {
    provider: 'openai', model: 'fixture-text', requests,
    inputTokens: 17 * requests, outputTokens: 9 * requests, totalTokens: 26 * requests, missingUsage: 0,
  });
}

async function verifyRewrites(page, locked) {
  await selectDraftBlock(page, '제목');
  await button(page, '블록 고정 해제').waitFor();
  assert.deepEqual(await readDraft(page, locked.id), locked);
  const heading = locked.blocks.find(({ type }) => type === 'heading');
  await assert.rejects(page.evaluate(({ id, blockId, expectedRevision, instruction }) => window.devlog.ai.rewrite({
    id, blockId, expectedRevision, instruction, provider: 'openai', model: 'fixture-text',
  }), { id: locked.id, blockId: heading.id, expectedRevision: locked.revision,
    instruction: rejectedRewrite.instruction }), /BLOCK_LOCKED/);
  await assertOpenAIUsage(page, 1);
  await captureWithoutOverflow(page, 'fixture-draft-locked-narrow-dark.png');
  await selectDraftBlock(page, '문단');

  await setTheme(page, 'light');
  const rejected = await openRewrite(page, rejectedRewrite);
  await captureWithoutOverflow(page, 'fixture-draft-rewrite-narrow-light.png');
  const pending = await readDraft(page, locked.id);
  assert.equal(pending.proposals.length, 1);
  assert.deepEqual({ ...pending, proposals: [] }, locked);
  await assertOpenAIUsage(page, 2);
  await button(rejected, '수정안 취소').press('Enter');
  await rejected.waitFor({ state: 'hidden' });
  assert.deepEqual(await readDraft(page, locked.id), locked);
  await assertOpenAIUsage(page, 2);

  await setTheme(page, 'dark');
  const proposal = await openRewrite(page, acceptedRewrite);
  await captureWithoutOverflow(page, 'fixture-draft-rewrite-narrow-dark.png');
  assert.equal((await readDraft(page, locked.id)).markdown, locked.markdown);
  await button(proposal, '수정안 수락').press('Enter');
  await proposal.waitFor({ state: 'hidden' });
  const saved = await readDraft(page, locked.id);
  const markdown = locked.markdown.replace(editedParagraph, acceptedRewrite.response);
  assertDraftChange(locked, saved, markdown);
  assert.deepEqual(saved.blocks, locked.blocks.map((entry) => entry.type === 'paragraph'
    ? { ...entry, text: entry.text.replace(editedParagraph, acceptedRewrite.response) } : entry));
  await assertOpenAIUsage(page, 3);
  await assertOriginalNote(page);
  return saved;
}

async function verifyHistoryRestore(app, page, locked, accepted) {
  const current = await unlockHeading(page, accepted);
  const usage = await page.evaluate(() => window.devlog.ai.usage());
  const history = await listDraftVersions(page, current.id);
  assert.deepEqual(history.map(({ revision, reason, sourceRevision }) => [revision, reason, sourceRevision]), [
    [current.revision, 'lock', null], [accepted.revision, 'accept', null], [locked.revision, 'lock', null],
    [3, 'edit', null], [2, 'edit', null], [1, 'generate', null],
  ]);
  assert.ok(history.every(({ createdAt }) => Number.isInteger(createdAt)));
  const prior = await readDraftVersion(page, current.id, locked.revision);
  assert.deepEqual(prior, { ...history[2], id: locked.id, markdown: locked.markdown, blocks: locked.blocks });
  assert.deepEqual(await readDraft(page, current.id), current);

  await button(page, '초안 이력').press('Enter');
  await page.getByRole('heading', { name: '초안 이력', exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === '초안 이력');
  const versionPicker = page.getByLabel('비교할 버전', { exact: true });
  const selected = page.getByLabel('선택 버전 원문', { exact: true });
  const latest = page.getByLabel('현재 저장본 원문', { exact: true });
  await versionPicker.selectOption(String(locked.revision));
  await selected.filter({ hasText: editedParagraph }).waitFor();
  assert.equal(await selected.textContent(), locked.markdown);
  assert.equal(await latest.textContent(), current.markdown);
  const lockChanges = page.getByRole('list', { name: '고정 상태 변경', exact: true });
  await lockChanges.waitFor();
  assert.equal(await lockChanges.getByRole('listitem').count(), 1);
  assert.match(await lockChanges.getByRole('listitem').innerText(), /고정됨\s*→\s*고정 해제/);

  await setTheme(page, 'light');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 800));
  await page.waitForFunction(() => innerWidth > 560);
  await captureWithoutOverflow(page, 'fixture-draft-history-light.png');
  await setTheme(page, 'dark');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
  await page.waitForFunction(() => innerWidth <= 560);
  await captureWithoutOverflow(page, 'fixture-draft-history-narrow-dark.png');

  await button(page, '이 버전 복원').press('Enter');
  await page.getByRole('heading', { name: 'AI 초안', exact: true }).waitFor();
  if (await button(page, 'Markdown 편집').isVisible()) await button(page, 'Markdown 편집').press('Enter');
  assert.equal(await draftEditor(page).inputValue(), locked.markdown);
  const restored = await readDraft(page, current.id);
  assertDraftChange(current, restored, locked.markdown);
  assert.deepEqual(restored.blocks, locked.blocks);
  const restoredHistory = await listDraftVersions(page, current.id);
  const [newVersion, ...previous] = restoredHistory;
  assert.deepEqual(previous, history);
  assert.deepEqual(newVersion, {
    revision: restored.revision, reason: 'restore', sourceRevision: locked.revision, createdAt: newVersion.createdAt,
  });
  assert.ok(Number.isInteger(newVersion.createdAt));
  await assert.rejects(page.evaluate((params) => window.devlog.drafts.restore(params), {
    id: current.id, revision: 1, expectedRevision: current.revision,
  }), /CONFLICT/);
  assert.deepEqual(await readDraft(page, current.id), restored);
  assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), usage);
  await assertOriginalNote(page);
  return { restored, restoredHistory, usage };
}

async function verifyPreviewStructure(article) {
  await article.getByRole('heading', { name: '얕은 복사 기록', exact: true }).waitFor();
  await article.getByRole('heading', { name: '복사 결과 미리보기', exact: true }).waitFor();
  assert.equal(await article.locator('p').filter({ hasText: '아직 저장하지 않은 합성 문단입니다.' }).count(), 1);
  assert.equal(await article.getByRole('listitem').count(), 2);
  assert.equal(await article.locator('strong').filter({ hasText: '중첩 리스트' }).count(), 1);
  await article.getByRole('table').getByRole('cell', { name: '공유됨', exact: true }).waitFor();
  assert.match(await article.locator('pre code').textContent(), /outer = \[\[1\]\]\ncloned = outer\.copy\(\)/);
  assert.match(await article.locator('blockquote').textContent(), /실제 실험 기록과 별도로 둔 참고/);
  await article.locator('span.article-link').filter({ hasText: '외부 참고 링크' }).click();
  await text(article, '이미지 · 외부 합성 그림').waitFor();
  assert.equal(await article.locator('a[href], img[src], [data-preview-fixture]').count(), 0);
}

async function verifyBlogPreview(app, page, saved, versions, usage) {
  await button(page, 'Markdown 편집').press('Enter');
  const editor = draftEditor(page);
  const unsaved = saved.markdown + previewAddendum;
  await editor.fill(unsaved);
  const editedView = await editor.evaluate((field) => {
    const start = field.value.indexOf('아직 저장하지 않은 합성 문단입니다.');
    field.setSelectionRange(start, start + '아직 저장하지 않은 합성 문단입니다.'.length);
    field.scrollTop = field.scrollHeight;
    return { start: field.selectionStart, end: field.selectionEnd, scroll: field.scrollTop };
  });
  await text(page, '저장되지 않은 초안 변경 사항').waitFor();

  const externalAddress = /^https?:\/\//;
  const externalRequests = [];
  const blockExternal = (route) => {
    externalRequests.push(route.request().url());
    return route.abort();
  };
  await page.route(externalAddress, blockExternal);
  try {
    const editorLocation = page.url();
    const originalWindowSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
    await setTheme(page, 'dark');
    await button(page, '블로그 미리보기').press('Enter');
    const heading = page.getByRole('heading', { name: '블로그 미리보기', exact: true });
    await heading.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '블로그 미리보기');
    const article = page.getByRole('article', { name: '블로그 본문', exact: true });
    await verifyPreviewStructure(article);
    assert.equal(page.url(), editorLocation);
    assert.equal(app.windows().length, 1);

    const appearance = page.getByLabel('미리보기 외관', { exact: true });
    await appearance.selectOption('light');
    await page.locator('.blog-preview-page[data-blog-theme="light"]').waitFor();
    assert.equal(await article.evaluate(node => getComputedStyle(node).colorScheme), 'light');
    assert.equal(await page.evaluate(() => window.devlog.getTheme()), 'dark');
    await heading.scrollIntoViewIfNeeded();
    await captureWithoutOverflow(page, 'fixture-blog-preview-light.png');

    await setTheme(page, 'light');
    await appearance.selectOption('dark');
    await page.locator('.blog-preview-page[data-blog-theme="dark"]').waitFor();
    assert.equal(await article.evaluate(node => getComputedStyle(node).colorScheme), 'dark');
    assert.equal(await page.evaluate(() => window.devlog.getTheme()), 'light');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
    await page.waitForFunction(() => innerWidth <= 560);
    await captureWithoutOverflow(page, 'fixture-blog-preview-narrow-dark.png');

    await app.evaluate(({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0].setSize(width, height), originalWindowSize);
    await page.waitForFunction(() => innerWidth > 560);
    await button(page, '초안 편집').press('Enter');
    await editor.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '블로그 미리보기');
    assert.equal(await editor.inputValue(), unsaved);
    assert.deepEqual(await editor.evaluate((field) => ({
      start: field.selectionStart, end: field.selectionEnd, scroll: field.scrollTop,
    })), editedView);
    assert.deepEqual(externalRequests, []);
  } finally {
    await page.unroute(externalAddress, blockExternal);
  }

  assert.deepEqual(await readDraft(page, saved.id), saved);
  assert.deepEqual(await listDraftVersions(page, saved.id), versions);
  assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), usage);
  await assertOriginalNote(page);
  await button(page, '변경 취소').press('Enter');
  assert.equal(await editor.inputValue(), saved.markdown);
}

async function verifyDraftsAfterNoteSwitch(page, storedDraft) {
  await button(page, '메모 편집').click();
  const library = page.getByRole('navigation', { name: '내 메모' });
  const otherNote = '초안이 없는 별도 검수 메모';
  await button(library, '새 글').click();
  await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.value === '');
  await page.getByRole('textbox', { name: '메모', exact: true }).fill(otherNote);
  await button(library, otherNote).waitFor();
  const notes = await page.evaluate(() => window.devlog.listNotes());
  const other = notes.find(({ title }) => title === otherNote);
  assert.ok(other);
  assert.deepEqual(await listDrafts(page, other.id), []);
  await openSavedDrafts(page);
  await text(page, '이 메모로 AI 초안을 만들면 여기에 저장됩니다.').waitFor();

  await button(library, sourceNote.split('\n')[0]).click();
  await page.waitForFunction((expected) => document.querySelector('[aria-label="메모"]')?.value === expected, sourceNote);
  await assertOriginalNote(page);
  await openSavedDrafts(page);
  await chooseDraft(page, /OpenAI · fixture-text/);
  assert.equal(await draftEditor(page).inputValue(), storedDraft.markdown);
  assert.deepEqual(await readDraft(page, storedDraft.id), storedDraft);
}

async function verifyOfflineUI(directory) {
  const profile = path.join(directory, 'fixture-profile');
  const bundle = path.join(directory, 'DevLog Agent.app');
  await fs.cp(appBundle, bundle, { recursive: true, verbatimSymlinks: true });
  const fixtureEngine = path.join(bundle, engine);
  await fs.copyFile(path.join(__dirname, 'ai-engine-fixture.py'), fixtureEngine);
  await fs.chmod(fixtureEngine, 0o700);
  await fs.mkdir(shots, { recursive: true });
  await fs.mkdir(generationShots, { recursive: true });

  let app = await launch(bundle, profile, true);
  try {
    let page = await openWindow(app, profile);
    const editor = page.getByRole('textbox', { name: '메모', exact: true });
    await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
    await setTheme(page, 'light');
    await openSettings(page, true);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'AI 설정');
    await text(page, '등록된 키 없음').waitFor();
    await text(page, '아직 완료된 AI 초안 또는 수정안 생성이 없습니다.').waitFor();
    await saveKey(page, '키 등록', 'devlog-e2e-openai-first');
    await checkConnection(page, ['fixture-first']);
    await saveKey(page, '키 교체', 'devlog-e2e-openai-replacement');
    await checkConnection(page, ['fixture-text', 'fixture-text-small']);
    await saveModel(page, 'fixture-text');

    await button(page, '편집 화면으로').click();
    await page.waitForFunction(() => document.activeElement?.textContent === 'AI 설정');
    await editor.fill(sourceNote);
    await text(page, '로컬에 저장됨').waitFor();
    await page.locator('details.writing-settings > summary').click();
    const manager = page.locator('.preset-manager > summary');
    await manager.click();
    await page.getByLabel('프리셋 이름',{exact:true}).fill(presetFixture.presetName);
    await page.getByLabel('작성 규칙',{exact:true}).fill(presetFixture.presetRules);
    await page.getByLabel('기본 글 유형',{exact:true}).selectOption(generationFixture.openai.articleType);
    await button(page, '프리셋 저장').click();
    const preset = page.getByLabel('작성 프리셋',{exact:true});
    await preset.selectOption({label: `${presetFixture.presetName} · v1`});
    await manager.click();
    await page.getByLabel('꼭 담을 내용').fill('얕은 복사');
    await page.getByLabel('제외할 내용').fill('측정하지 않은 시간');
    await button(page, '작성 요청 저장').click();
    await text(page, '작성 요청을 저장했습니다.').waitFor();
    await openStyle(page);
    await enterStyle(page);
    await closeStyle(page, '문체 저장');
    assert.deepEqual(await styleState(page), { version: 1, rules: styleRules, examples: styleExamples });
    await generate(page, 'OpenAI', 'fixture-text');
    const openai = await listProviderDraft(page, 'openai', 'fixture-text');
    const draftBuffer = draftEditor(page);
    const unsavedDraft = openai.markdown + '\n\n문체 설정을 여는 동안 보존할 합성 문단입니다.';
    await draftBuffer.fill(unsavedDraft);
    await draftBuffer.evaluate((field) => field.setSelectionRange(field.value.length - 4, field.value.length));
    await verifyGenerationUI(app, page, openai, { mode: 'light', width: 1080, height: 800 });
    const usageBeforeStyleEdit = await page.evaluate(() => window.devlog.ai.usage());
    await openStyle(page);
    await styleField(page).fill(revisedRules);
    await button(page, '예시 2 삭제').press('Enter');
    await closeStyle(page, '문체 저장');
    assert.deepEqual(await styleState(page), { version: 2, rules: revisedRules, examples: styleExamples.slice(0, 1) });
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), usageBeforeStyleEdit);
    assert.deepEqual(await readDraft(page, openai.id), openai);
    await assertOriginalNote(page);
    assert.equal(await draftBuffer.inputValue(), unsavedDraft);
    assert.deepEqual(await draftBuffer.evaluate((field) => [field.selectionStart, field.selectionEnd]),
      [unsavedDraft.length - 4, unsavedDraft.length]);
    await draftBuffer.fill(openai.markdown);
    await button(page, '메모 편집').click();
    assert.equal(await editor.inputValue(), sourceNote);
    if (!(await articleType(page).isVisible())) {
      await page.locator('details.writing-settings > summary').click();
    }
    if (!(await page.getByLabel('프리셋 이름',{exact:true}).isVisible())) {
      await manager.click();
    }
    await page.getByLabel('관리할 프리셋').selectOption({label:presetFixture.presetName});
    await page.getByLabel('작성 규칙',{exact:true}).fill(presetFixture.revisedRules);
    await page.getByLabel('기본 글 유형',{exact:true}).selectOption(presetFixture.revisedType);
    await button(page, '프리셋 저장').click();
    await text(page.locator('.preset-manager'), '프리셋을 저장했습니다.').waitFor();
    assert.match(await preset.locator('option:checked').textContent(), /v1 \(고정됨\)/);
    await manager.click();
    await articleType(page).selectOption(generationFixture.gemini.articleType);
    await button(page, '작성 요청 저장').click();
    await text(page, '작성 요청을 저장했습니다.').waitFor();
    assert.deepEqual(await readDraft(page, openai.id), openai);

    await openSettings(page);
    await page.getByLabel('제공자', { exact: true }).selectOption('gemini');
    await saveKey(page, '키 등록', 'devlog-e2e-gemini');
    await checkConnection(page, ['fixture-gemini']);
    await saveModel(page, 'fixture-gemini');
    await button(page, '편집 화면으로').click();
    await setTheme(page, 'dark');
    await addGenerationAttachments(page);
    await generate(page, 'Gemini', 'fixture-gemini', true);
    const gemini = await listProviderDraft(page, 'gemini', 'fixture-gemini');
    assert.notEqual(openai.id, gemini.id);
    assert.notEqual(openai.snapshotId, gemini.snapshotId);
    assert.equal((await listDrafts(page)).length, 2);
    await verifyGenerationUI(app, page, gemini, { mode: 'dark', width: 560, height: 700 });
    await page.screenshot({ path: path.join(shots, 'fixture-draft-dark.png') });
    await assertOriginalNote(page);
    const storedDraft = await editStoredDraft(page, openai, gemini);
    await verifyDraftsAfterNoteSwitch(page, storedDraft);
    const lockedDraft = await lockHeading(page, storedDraft);

    await openSettings(page);
    const usage = page.getByRole('table', { name: '모델별 사용량' });
    await usage.waitFor();
    assert.deepEqual(await usage.locator('tbody tr').evaluateAll((rows) => [...rows].map((row) =>
      [...row.cells].map((cell) => cell.innerText))), [
      ['fixture-gemini\nGemini', '1', '미제공', '6', '미제공', '1'],
      ['fixture-text\nOpenAI', '1', '17', '9', '26', '0'],
    ]);
    await setTheme(page, 'light');
    await page.screenshot({ path: path.join(shots, 'fixture-settings-light.png') });
    await setTheme(page, 'dark');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
    await page.waitForFunction(() => innerWidth <= 560);
    await captureWithoutOverflow(page, 'fixture-settings-narrow-dark.png');

    await button(page, '키 삭제').click();
    await button(page, '취소').click();
    await button(page, '연결 확인').waitFor();
    await button(page, '키 삭제').click();
    await button(page, '키 삭제 확인').click();
    await text(page, 'API 키를 키체인에서 삭제했어요.').waitFor();
    assert.deepEqual(await page.evaluate(async () => (await window.devlog.ai.settings()).providers.map(({ hasKey }) => hasKey)), [true, false]);
    await page.getByLabel('제공자', { exact: true }).selectOption('openai');
    await saveModel(page, 'fixture-text');

    await app.close();
    app = await launch(bundle, profile, true);
    page = await openWindow(app, profile);
    await assertOriginalNote(page);
    assert.equal((await listDrafts(page)).length, 2);
    await openSavedDrafts(page);
    await chooseDraft(page, /OpenAI · fixture-text/);
    assert.equal(await draftEditor(page).inputValue(), lockedDraft.markdown);
    assert.deepEqual(await readDraft(page, lockedDraft.id), lockedDraft);
    await setTheme(page, 'dark');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
    await page.waitForFunction(() => innerWidth <= 560);
    await captureWithoutOverflow(page, 'fixture-draft-narrow-dark.png');
    const block = await selectDraftBlock(page, '문단');
    assert.ok((await block.inputValue()).includes(editedParagraph));
    await captureWithoutOverflow(page, 'fixture-draft-block-narrow-dark.png');
    const accepted = await verifyRewrites(page, lockedDraft);
    const { restored, restoredHistory, usage: restoredUsage } = await verifyHistoryRestore(app, page, lockedDraft, accepted);

    await app.close();
    app = await launch(bundle, profile, true);
    page = await openWindow(app, profile);
    await openSavedDrafts(page);
    await chooseDraft(page, /OpenAI · fixture-text/);
    assert.equal(await draftEditor(page).inputValue(), restored.markdown);
    await selectDraftBlock(page, '제목');
    await button(page, '블록 고정 해제').waitFor();
    assert.deepEqual(await readDraft(page, restored.id), restored);
    assert.deepEqual(await listDraftVersions(page, restored.id), restoredHistory);
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), restoredUsage);
    assert.deepEqual(await readDraft(page, gemini.id), gemini);
    await assertOriginalNote(page);
    await verifyBlogPreview(app, page, restored, restoredHistory, restoredUsage);
  } finally {
    await app.close();
  }
  console.log('복제 패키지 양 제공자 합성 응답의 글 유형 우선순위·고정 프리셋·문체·인용 근거와 초안 편집 회귀 검증 통과');
}

async function assertOriginalNote(page) {
  const note = await page.evaluate((noteId) => window.devlog.readNote({ noteId }), sourceNoteId);
  assert.deepEqual(note, { id: sourceNoteId, text: sourceNote, revision: 1 });
}

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-ai-e2e-'));
  try {
    await verifyPackagedIPC(directory);
    await verifyOfflineUI(directory);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
