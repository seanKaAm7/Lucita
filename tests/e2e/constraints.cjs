const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { root, openWindow, prepareFixture, setTheme, captureWithoutOverflow } = require('./ai-app-fixture.cjs');
const fixture = require('./constraints-fixture.json');

const shots = path.join(root, '.devlog-local/e2e/constraints');
const noteId = 'legacy';
const selection = { provider: 'openai', model: 'fixture-constraints' };
const presetName = '복사 실험 기록';
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const text = (page, value) => page.getByText(value, { exact: typeof value === 'string' });
const noteField = (page) => page.getByRole('textbox', { name: '메모', exact: true });
const draftField = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });
const writingPanel = (page) => page.locator('.writing-settings');
const writingList = (page) => page.getByRole('list', { name: '작성 조건 목록' });
const reviewPanel = (page) => page.locator('details.draft-constraint-review');
const item = (region, value) => region.getByRole('listitem').filter({ hasText: value });

const request = (page) => page.evaluate((noteId) => window.devlog.getRequest({ noteId }), noteId);
const note = (page) => page.evaluate((noteId) => window.devlog.readNote({ noteId }), noteId);
const usage = (page) => page.evaluate(() => window.devlog.ai.usage());
const drafts = (page) => page.evaluate((noteId) => window.devlog.drafts.list({ noteId }), noteId);
const draft = (page, id) => page.evaluate((id) => window.devlog.drafts.get({ id }), id);
const versions = (page, id) => page.evaluate((id) => window.devlog.drafts.versions({ id }), id);
const result = (entry, kind) => entry.constraintResults.find((condition) => condition.kind === kind);

async function prepareWritingSettings(page) {
  await page.evaluate(async ({ selection, presetName, fixture }) => {
    await window.devlog.ai.saveKey({ provider: selection.provider, key: 'devlog-e2e-constraints' });
    await window.devlog.ai.select(selection);
    await window.devlog.style.save({ expectedVersion: 0, rules: fixture.styleRules, examples: [fixture.styleExample] });
    await window.devlog.createPreset({ name: presetName, rules: fixture.presetRules, articleType: fixture.articleType });
  }, { selection, presetName, fixture });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
}

async function writeKoreanNote(page) {
  const editor = noteField(page);
  const cdp = await page.context().newCDPSession(page);
  await editor.focus();
  await cdp.send('Input.imeSetComposition', { text: 'ㅎ', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: fixture.note });
  await cdp.detach();
  await text(page, '로컬에 저장됨').waitFor();
  const stored = await note(page);
  assert.equal(stored.text, fixture.note);
  assert.equal(stored.revision, 1);
  return stored;
}

async function openWriting(page) {
  const summary = writingPanel(page).locator(':scope > summary');
  if (!await writingPanel(page).evaluate((panel) => panel.open)) await summary.press('Enter');
  const conditions = writingPanel(page).locator('details.writing-conditions');
  await conditions.waitFor();
  if (!await conditions.evaluate((panel) => panel.open)) await conditions.locator(':scope > summary').press('Enter');
  await button(page, '조건 직접 입력').waitFor();
}

async function addDirect(page, label, value) {
  await button(page, '조건 직접 입력').press('Enter');
  await page.getByLabel('조건 유형', { exact: true }).selectOption({ label });
  await page.getByRole('textbox', { name: '조건 내용', exact: true }).fill(value);
  await button(page, '조건에 추가').press('Enter');
  await item(writingList(page), value).waitFor();
}

async function addRange(page, label, value) {
  const editor = noteField(page);
  await editor.focus();
  const selected = await editor.evaluate((field, excerpt) => {
    const start = field.value.indexOf(excerpt);
    field.setSelectionRange(start, start + excerpt.length - 1);
    return start >= 0;
  }, value);
  assert.ok(selected);
  await page.keyboard.press('Shift+ArrowRight');
  assert.equal(await editor.evaluate((field) => field.value.slice(field.selectionStart, field.selectionEnd)), value);
  await page.keyboard.press('Tab');
  const add = button(page, '선택한 메모에 조건 추가');
  assert.ok(await add.evaluate((element) => element === document.activeElement));
  await page.keyboard.press('Enter');
  await page.getByLabel('조건 유형', { exact: true }).selectOption({ label });
  await button(page, '조건에 추가').press('Enter');
  await item(writingList(page), value).waitFor();
}

function rangeOf(value) {
  const index = fixture.note.indexOf(value);
  return { start: [...fixture.note.slice(0, index)].length, end: [...fixture.note.slice(0, index + value.length)].length };
}

async function recordConstraints(page) {
  await openWriting(page);
  await page.getByLabel('작성 프리셋', { exact: true }).selectOption({ label: `${presetName} · v1` });
  await page.getByLabel('이 글의 추가 요청', { exact: true }).fill(fixture.instructions);
  await addDirect(page, '의미 유지', fixture.meaning);
  const temporary = '삭제할 임시 작성 조건';
  await addDirect(page, '의미 유지', temporary);
  await button(item(writingList(page), temporary), '조건 수정').press('Enter');
  const revised = '변경 후 삭제할 임시 조건';
  await page.getByRole('textbox', { name: '조건 내용', exact: true }).fill(revised);
  await button(page, '조건 변경').press('Enter');
  await button(item(writingList(page), revised), '조건 삭제').press('Enter');
  await item(writingList(page), revised).waitFor({ state: 'detached' });
  await addRange(page, '원문 유지', fixture.verbatim);
  await addRange(page, '제외', fixture.excluded);

  assert.deepEqual((await request(page)).constraints, []);
  await button(page, '작성 요청 저장').press('Enter');
  await text(page, '작성 요청을 저장했습니다.').waitFor();
  const saved = await request(page);
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.constraints.map(({ id, ...condition }) => condition), [
    { kind: 'must_include_meaning', text: fixture.meaning, range: null },
    { kind: 'preserve_verbatim', text: fixture.verbatim, range: rangeOf(fixture.verbatim) },
    { kind: 'exclude', text: fixture.excluded, range: rangeOf(fixture.excluded) },
  ]);
  assert.equal(new Set(saved.constraints.map(({ id }) => id)).size, 3);
  await writingList(page).scrollIntoViewIfNeeded();
  await captureWithoutOverflow(page, 'fixture-constraints-input-light.png', shots);
  return saved;
}

async function addAttachment(page) {
  const attachment = fixture.attachment;
  const region = page.getByRole('region', { name: '첨부 자료', exact: true });
  await region.drop({ files: [
    { name: attachment.originalName, mimeType: 'text/plain', buffer: Buffer.from(attachment.content) },
  ] });
  const entry = region.locator('details').filter({ hasText: attachment.originalName });
  await entry.locator('summary').press('Enter');
  await entry.getByLabel('용도', { exact: true }).selectOption('body');
  await entry.getByLabel('배치 요청', { exact: true }).fill(attachment.placementHint);
  await button(entry, '첨부 설정 저장').press('Enter');
  await text(region, '첨부 설정을 저장했어요.').waitFor();
  await entry.locator('summary').press('Enter');
}

async function rejectInvalidRequests(page, saved) {
  await assert.rejects(page.evaluate(({ saved, excluded }) => {
    const { noteId, revision, mustInclude, exclude, instructions, presetId, presetVersion, articleType, constraints } = saved;
    return window.devlog.saveRequest({
      noteId, expectedRevision: revision, mustInclude, exclude, instructions, presetId, presetVersion, articleType,
      constraints: [...constraints, { id: 'overlap', kind: 'preserve_verbatim', text: excluded, range: null }],
    });
  }, { saved, excluded: fixture.excluded }), /CONSTRAINT_CONFLICT/);
  assert.deepEqual(await request(page), saved);

  await noteField(page).fill('수정한 원본 범위\n' + fixture.note);
  await text(page, '로컬에 저장됨').waitFor();
  const moved = await note(page);
  assert.equal(moved.text, '수정한 원본 범위\n' + fixture.note);
  await button(page, 'AI 초안 만들기').press('Enter');
  await page.getByRole('alert').filter({ hasText: /^메모가 바뀌었어요\. 작성 조건에서 범위를 다시 지정해 주세요\.$/ }).waitFor();
  await text(item(writingList(page), fixture.verbatim), '메모가 바뀌었어요. 범위를 다시 지정해 주세요.').waitFor();
  assert.deepEqual(await usage(page), []);
  assert.deepEqual(await drafts(page), []);
  await noteField(page).fill(fixture.note);
  await text(page, '로컬에 저장됨').waitFor();
  assert.equal((await note(page)).text, fixture.note);
}

async function openReview(page) {
  const panel = reviewPanel(page);
  await panel.waitFor({ state: 'attached' });
  if (!await panel.evaluate((element) => element.open)) {
    await panel.locator(':scope > summary').press('Enter');
  }
  await item(panel, fixture.meaning).waitFor();
  return panel;
}

async function readGeneratedDraft(page) {
  await button(page, 'AI 초안 만들기').press('Enter');
  await page.getByRole('heading', { name: 'AI 초안', exact: true }).waitFor();
  const list = await drafts(page);
  assert.equal(list.length, 1);
  const generated = await draft(page, list[0].id);
  assert.equal(generated.markdown, [`# ${fixture.title}`, fixture.verbatim, fixture.explanation].join('\n\n'));
  assert.equal(generated.generation.claims[0].status, 'matched');
  assert.equal((await note(page)).text, fixture.note);
  assert.deepEqual(await usage(page), [{ ...selection, requests: 1, inputTokens: 35, outputTokens: 10, totalTokens: 45, missingUsage: 0 }]);
  return generated;
}

async function confirmMeaning(page, panel, entry) {
  const row = item(panel, fixture.meaning);
  const block = entry.blocks.find(({ text }) => text.includes(fixture.explanation));
  assert.ok(block, '확인할 합성 문단이 없습니다.');
  await text(row, '확인 필요').waitFor();
  await row.getByLabel('반영 블록', { exact: true }).selectOption(block.id);
  await button(row, '반영 확인').press('Enter');
  await text(row, '반영됨').waitFor();
  const saved = await draft(page, entry.id);
  assert.equal(saved.revision, entry.revision);
  assert.equal(saved.markdown, entry.markdown);
  assert.deepEqual(result(saved, 'must_include_meaning').blockIds, [block.id]);
  return saved;
}

async function verifyReview(app, page, generated) {
  const panel = await openReview(page);
  const meaning = item(panel, fixture.meaning);
  const verbatim = item(panel, fixture.verbatim);
  const excluded = item(panel, fixture.excluded);
  await text(meaning, '확인 필요').waitFor();
  await text(verbatim, '반영됨').waitFor();
  await text(excluded, '제외됨').waitFor();
  assert.equal(result(generated, 'must_include_meaning').state, 'needs_confirmation');
  const verbatimBlock = generated.blocks.find(({ text }) => text.includes(fixture.verbatim));
  assert.deepEqual(result(generated, 'preserve_verbatim').blockIds, [verbatimBlock.id]);
  const history = await versions(page, generated.id);
  const observed = await usage(page);

  const confirmed = await confirmMeaning(page, panel, generated);
  const originalReview = result(generated, 'must_include_meaning');
  assert.equal(result(confirmed, 'must_include_meaning').reviewRevision, originalReview.reviewRevision + 1);
  await assert.rejects(page.evaluate((params) => window.devlog.drafts.reviewConstraint(params), {
    id: generated.id, expectedRevision: generated.revision,
    constraintId: originalReview.id, expectedReviewRevision: originalReview.reviewRevision,
    action: 'reset', blockId: null,
  }), /CONFLICT/);
  assert.deepEqual(await versions(page, generated.id), history);
  assert.deepEqual(await usage(page), observed);

  await panel.locator(':scope > summary').scrollIntoViewIfNeeded();
  await captureWithoutOverflow(page, 'fixture-constraints-review-light.png', shots);
  await button(verbatim, /^2번 블록으로 이동$/).press('Enter');
  const blockField = page.getByRole('textbox', { name: '블록 Markdown 원문', exact: true });
  await blockField.waitFor();
  assert.ok((await blockField.inputValue()).includes(fixture.verbatim));
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '블록 Markdown 원문');
  await button(page, 'Markdown 편집').press('Enter');
  const changedMarkdown = generated.markdown
    .replace(fixture.verbatim, '실행 기록의 원문을 고쳤다.')
    .replace(fixture.explanation, '확인한 문단의 설명을 수정했다.')
    .concat(`\n\n검수용 변경 · ${fixture.excluded}`);
  await draftField(page).fill(changedMarkdown);
  await button(page, '초안 저장').press('Enter');
  await text(verbatim, '미충족').waitFor();
  await text(excluded, '제외 문구 발견').waitFor();
  await text(meaning, '확인 필요').waitFor();
  const changed = await draft(page, generated.id);
  assert.equal(changed.revision, generated.revision + 1);
  assert.equal(changed.markdown, changedMarkdown);
  assert.deepEqual(result(changed, 'preserve_verbatim').blockIds, []);
  assert.ok(result(changed, 'exclude').blockIds.length > 0);
  await button(verbatim, '필수 해제').press('Enter');
  await text(verbatim, '필수 해제됨').waitFor();
  const waived = await draft(page, generated.id);
  assert.equal(waived.revision, changed.revision);
  assert.equal(result(waived, 'preserve_verbatim').state, 'waived_by_user');

  await setTheme(page, 'dark');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 760));
  await page.waitForFunction(() => innerWidth <= 560);
  await panel.locator(':scope > summary').evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await captureWithoutOverflow(page, 'fixture-constraints-review-narrow-dark.png', shots);
  assert.deepEqual(await usage(page), observed);
  return waived;
}

async function verifyRestart(page, saved, waived) {
  await noteField(page).waitFor();
  assert.equal((await note(page)).text, fixture.note);
  assert.deepEqual(await request(page), saved);
  await button(page, '저장된 초안').press('Enter');
  await page.getByRole('list', { name: '저장된 초안 목록' })
    .getByRole('button', { name: /OpenAI · fixture-constraints/ }).click();
  await draftField(page).waitFor();
  const panel = await openReview(page);
  const row = item(panel, fixture.verbatim);
  await text(row, '필수 해제됨').waitFor();
  assert.deepEqual(await draft(page, waived.id), waived);
  await button(row, '검토 취소').press('Enter');
  await text(row, '미충족').waitFor();
  const reset = await draft(page, waived.id);
  assert.equal(reset.revision, waived.revision);
  assert.equal(result(reset, 'preserve_verbatim').reviewRevision, result(waived, 'preserve_verbatim').reviewRevision + 1);
}

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-constraints-e2e-'));
  let app;
  try {
    const { profile, launch } = await prepareFixture(directory);
    await fs.mkdir(shots, { recursive: true });
    app = await launch();
    let page = await openWindow(app, profile);
    await setTheme(page, 'light');
    await prepareWritingSettings(page);
    await writeKoreanNote(page);
    await addAttachment(page);
    const saved = await recordConstraints(page);
    await rejectInvalidRequests(page, saved);
    const generated = await readGeneratedDraft(page);
    const waived = await verifyReview(app, page, generated);

    await app.close();
    app = await launch();
    page = await openWindow(app, profile);
    await verifyRestart(page, saved, waived);
    console.log('복제 패키지 작성 조건·한국어 범위 입력·전송 전 가리기·연결 문단 및 재검토·재실행 검증 통과');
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
