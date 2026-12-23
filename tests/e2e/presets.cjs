const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { root, appBundle, launch, openWindow, setTheme, captureWithoutOverflow } = require('./ai-app-fixture.cjs');
const fixture = require('../../contracts/fixtures/preset-reuse.json');

const shots = path.join(root, '.devlog-local/e2e/presets');
const legacyId = 'legacy';
const sourceTitle = '배열 복사 실습';
const pinnedTitle = '기본 프리셋으로 시작한 메모';
const sourceText = `${sourceTitle}\n관찰한 배열의 길이를 기록했다.\n${fixture.privateText}`;
const mustInclude = '이 글에만 담을 실행 결과';
const exclude = '실험하지 않은 비교 결과';
const instructions = '이 글에서만 두 문장으로 요약한다.';
const styleRules = '이 문체는 프리셋에 복사하지 않는다.';
const attachmentName = '합성 참고 자료.txt';
const typeOnlyName = '공통 글 유형';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const labeled = (scope, name) => scope.getByLabel(name, { exact: true });
const text = (scope, value) => scope.getByText(value, { exact: true });
const writing = (page) => page.locator('details.writing-settings');
const manager = (page) => page.locator('details.preset-manager');
const library = (page) => page.getByRole('navigation', { name: '내 메모' });
const noteField = (page) => page.getByRole('textbox', { name: '메모', exact: true });
const requestPicker = (page) => labeled(page, '작성 프리셋');
const managePicker = (page) => labeled(manager(page), '관리할 프리셋');

const note = (page, noteId = legacyId) => page.evaluate((noteId) => window.devlog.readNote({ noteId }), noteId);
const request = (page, noteId = legacyId) => page.evaluate((noteId) => window.devlog.getRequest({ noteId }), noteId);
const presets = (page) => page.evaluate(() => window.devlog.listPresets());
const presetVersions = (page, id) => page.evaluate((id) => window.devlog.listPresetVersions({ id }), id);
const presetVersion = (page, id, version) => page.evaluate((params) => window.devlog.readPresetVersion(params), { id, version });
const writingPreview = (page, expectedRevision) => page.evaluate(
  (params) => window.devlog.previewFromWritingSettings(params), { noteId: legacyId, expectedRevision },
);

async function openDetails(details) {
  await details.waitFor();
  if (!await details.evaluate((element) => element.open)) {
    await details.locator(':scope > summary').press('Enter');
  }
}

async function closeDetails(details) {
  if (await details.evaluate((element) => element.open)) {
    await details.locator(':scope > summary').press('Enter');
  }
}

async function setFrame(app, page, width, height, mode) {
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height]);
  await page.waitForFunction((w) => w === 560 ? innerWidth <= w : innerWidth > 560, width);
  await setTheme(page, mode);
}

async function capture(page, anchor, filename) {
  await anchor.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await captureWithoutOverflow(page, filename, shots);
}

async function insertKorean(page, input, value, composition) {
  await input.focus();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', {
      text: composition, selectionStart: composition.length, selectionEnd: composition.length,
    });
    await session.send('Input.insertText', { text: value });
    assert.equal(await input.inputValue(), value);
  } finally {
    await session.detach();
  }
}

function assertPreset(preset, expected) {
  assert.ok(preset);
  const { name, description, rules, articleType } = preset;
  assert.deepEqual({ name, description, rules, articleType }, expected);
  assert.ok(Number.isInteger(preset.createdAt) && preset.createdAt > 0);
}

async function fillPreset(page, settings, { compose = false } = {}) {
  const panel = manager(page);
  await labeled(panel, '프리셋 이름').fill(settings.name);
  const description = labeled(panel, '프리셋 설명');
  if (compose) await insertKorean(page, description, settings.description, 'ㄱ');
  else await description.fill(settings.description);
  await labeled(panel, '작성 규칙').fill(settings.rules);
  await labeled(panel, '기본 글 유형').selectOption(settings.articleType);
}

async function createDefaultPreset(page) {
  await openDetails(writing(page));
  await openDetails(manager(page));
  await fillPreset(page, fixture.original, { compose: true });
  await button(manager(page), '프리셋 저장').press('Enter');
  await text(manager(page), '프리셋을 저장했습니다.').waitFor();
  const [created] = await presets(page);
  assertPreset(created, fixture.original);
  assert.equal(created.version, 1);
  assert.equal(created.restoredFrom, null);
  await button(manager(page), '기본값 지정').press('Enter');
  await button(manager(page), '기본값 해제').waitFor();
  assert.equal((await presets(page))[0].isDefault, true);
  await closeDetails(manager(page));
  return created;
}

async function saveWriting(page) {
  const save = writing(page).getByRole('button', {name:'작성 요청 저장', exact:true, disabled:false});
  await save.waitFor();
  await save.press('Enter');
  await text(writing(page), '작성 요청을 저장했습니다.').waitFor();
}

async function prepareSource(page, original) {
  await insertKorean(page, noteField(page), sourceText, 'ㅂ');
  await text(page, '로컬에 저장됨').waitFor();
  assert.deepEqual(await note(page), { id: legacyId, revision: 1, text: sourceText });

  const incidental = await page.evaluate(async ({ noteId, styleRules, attachmentName }) => {
    const attachment = await window.devlog.attachments.add({
      noteId, originalName: attachmentName, bytes: new TextEncoder().encode('복사 대상이 아닌 합성 첨부입니다.'),
    });
    const style = await window.devlog.style.save({ expectedVersion: 0, rules: styleRules, examples: [] });
    return { style, attachment };
  }, { noteId: legacyId, styleRules, attachmentName });

  await requestPicker(page).selectOption(`${original.id}:1`);
  await labeled(writing(page), '글 유형').selectOption(fixture.oneOffType);
  await labeled(writing(page), '꼭 담을 내용').fill(mustInclude);
  await labeled(writing(page), '제외할 내용').fill(exclude);
  await labeled(writing(page), '이 글의 추가 요청').fill(instructions);
  await button(writing(page), '조건 직접 입력').press('Enter');
  await labeled(writing(page), '조건 유형').selectOption({ label: '제외' });
  await labeled(writing(page), '조건 내용').fill(fixture.privateText);
  await button(writing(page), '조건에 추가').press('Enter');
  await saveWriting(page);
  const saved = await request(page);
  assert.equal(saved.presetId, original.id);
  assert.equal(saved.presetVersion, 1);
  assert.equal(saved.articleType, fixture.oneOffType);
  assert.equal(saved.constraints.length, 1);
  assert.equal(saved.constraints[0].text, fixture.privateText);
  return { saved, incidental };
}

async function createNote(page, title) {
  await button(library(page), '새 글').press('Enter');
  await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.value === '');
  await noteField(page).fill(title);
  await text(page, '로컬에 저장됨').waitFor();
  const row = await page.evaluate(async (title) => (await window.devlog.listNotes()).find((entry) => entry.title === title), title);
  assert.ok(row);
  return row.id;
}

async function selectNote(page, title, id) {
  const switcher = labeled(library(page), '메모 선택');
  if (await switcher.isVisible()) await switcher.selectOption(id);
  else await button(library(page), title).press('Enter');
  await page.waitForFunction((title) => document.querySelector('[aria-label="메모"]')?.value.split('\n')[0] === title, title);
}

async function verifySearch(page, original, other) {
  const search = labeled(manager(page), '프리셋 검색');
  const picker = managePicker(page);
  await picker.selectOption('');
  for (const query of [fixture.edited.description, fixture.edited.name]) {
    await search.fill(query);
    assert.deepEqual(await picker.locator('option').evaluateAll((options) =>
      options.map(({ value }) => value).filter(Boolean)), [original.id]);
  }
  await search.fill(other.description);
  assert.deepEqual(await picker.locator('option').evaluateAll((options) =>
    options.map(({ value }) => value).filter(Boolean)), [other.id]);
  await search.fill('');
}

async function editPreset(page, original) {
  await openDetails(writing(page));
  await openDetails(manager(page));
  await managePicker(page).selectOption(original.id);
  await fillPreset(page, fixture.edited);
  await button(manager(page), '프리셋 저장').press('Enter');
  await text(manager(page), '프리셋을 저장했습니다.').waitFor();
  const edited = (await presets(page)).find(({ id }) => id === original.id);
  assertPreset(edited, fixture.edited);
  assert.equal(edited.version, 2);
  assert.equal(edited.isDefault, true);

  // 검색어가 가리키는 한 항목만 남는지 두 개의 프리셋으로 확인한다.
  const other = await page.evaluate(() => window.devlog.createPreset({
    name: '대안 프리셋', description: '확인 결과 정리용', rules: '', articleType: null,
  }));
  await page.reload();
  await page.waitForFunction((title) => document.querySelector('[aria-label="메모"]')?.value.startsWith(title), sourceTitle);
  await openDetails(writing(page));
  await openDetails(manager(page));
  await verifySearch(page, original, other);
  await closeDetails(manager(page));
  assert.match(await requestPicker(page).locator('option:checked').textContent(), /실행 기록 · v1 \(고정됨\)/);
  return edited;
}

async function openReuse(page) {
  await button(writing(page), '새 프리셋으로 저장').press('Enter');
  const form = page.getByRole('region', { name: '현재 글에서 새 프리셋 만들기', exact: true });
  await labeled(form, '새 프리셋 이름').waitFor();
  return form;
}

async function verifyReuse(page, saved) {
  await labeled(writing(page), '이 글의 추가 요청').fill('아직 저장하지 않은 임시 작성 요청');
  await button(writing(page), '새 프리셋으로 저장').press('Enter');
  await text(writing(page), '작성 요청을 먼저 저장해 주세요.').waitFor();
  assert.equal(await labeled(page, '새 프리셋 이름').count(), 0);
  await button(writing(page), '변경 취소').press('Enter');
  assert.deepEqual(await request(page), saved);
  assert.deepEqual(await writingPreview(page, saved.revision), fixture.preview);

  let form = await openReuse(page);
  const chooseType = labeled(form, '글 유형 복사');
  const chooseRules = labeled(form, '작성 규칙 복사');
  await labeled(form, '새 프리셋 이름').fill(typeOnlyName);
  await chooseType.uncheck();
  await chooseRules.uncheck();
  assert.equal(await button(form, '새 프리셋 저장').isEnabled(), false);
  await chooseType.check();
  await button(form, '새 프리셋 저장').press('Enter');
  await button(writing(page), '나중에 선택').press('Enter');
  assert.deepEqual(await request(page), saved);
  const typeOnly = (await presets(page)).find(({ name }) => name === typeOnlyName);
  assertPreset(typeOnly, {
    name: typeOnlyName, description: '', rules: '', articleType: fixture.preview.articleType,
  });

  form = await openReuse(page);
  const name = labeled(form, '새 프리셋 이름');
  assert.equal(await name.inputValue(), '');
  await insertKorean(page, name, fixture.copy.name, 'ㄱ');
  await labeled(form, '작성 규칙 복사').check();
  await labeled(form, '글 유형 복사').check();
  await text(form, fixture.preview.rules).waitFor();
  const preview = await form.innerText();
  for (const value of [fixture.privateText, sourceTitle, mustInclude, exclude, instructions, styleRules, attachmentName]) {
    assert.ok(!preview.includes(value), `재사용 미리보기에 글별 값이 나타났습니다. ${value}`);
  }
  await capture(page, form, 'fixture-preset-reuse-light.png');
  await button(form, '새 프리셋 저장').press('Enter');
  await button(writing(page), '이 글에 적용').waitFor();
  const copied = (await presets(page)).find(({ name }) => name === fixture.copy.name);
  assertPreset(copied, { name: fixture.copy.name, description: '', ...fixture.preview });
  assert.equal(copied.isDefault, false);
  assert.equal(copied.version, 1);
  assert.deepEqual(await request(page), saved);

  await button(writing(page), '이 글에 적용').press('Enter');
  await text(writing(page), '이 글에 새 프리셋을 선택했어요. 작성 요청을 저장하면 적용됩니다.').waitFor();
  assert.equal(await requestPicker(page).inputValue(), `${copied.id}:1`);
  assert.deepEqual(await request(page), saved);
  await saveWriting(page);
  const applied = await request(page);
  assert.deepEqual(applied, {
    ...saved,
    revision: saved.revision + 1, presetId: copied.id, presetVersion: 1,
    presetName: copied.name, presetArticleType: copied.articleType, presetRules: copied.rules,
  });
  await assert.rejects(writingPreview(page, saved.revision), /CONFLICT/);
  return { copied, applied };
}

async function verifyHistory(app, page, original, edited) {
  await openDetails(manager(page));
  await managePicker(page).selectOption(original.id);
  const history = manager(page).locator('details').filter({ has: page.locator('summary').filter({ hasText: /^프리셋 이력/ }) });
  await openDetails(history);
  await labeled(history, '비교할 프리셋 버전').selectOption('1');
  const comparison = page.getByRole('region', { name: '프리셋 버전 비교', exact: true });
  await text(comparison, fixture.original.rules).waitFor();
  assert.equal(await labeled(comparison, '선택 버전 작성 규칙').textContent(), fixture.original.rules);
  assert.equal(await labeled(comparison, '현재 버전 작성 규칙').textContent(), edited.rules);
  assert.deepEqual((await presetVersions(page, original.id)).map(({ version }) => version), [2, 1]);
  const prior = await presetVersion(page, original.id, 1);
  assertPreset(prior, fixture.original);
  assert.equal(prior.restoredFrom, null);

  await setFrame(app, page, 560, 760, 'dark');
  const clearance = await history.evaluate(element => {
    const summary = element.querySelector('summary');
    const label = element.querySelector('label');
    const style = getComputedStyle(summary);
    const outline = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
    return label.getBoundingClientRect().top - summary.getBoundingClientRect().bottom - outline;
  });
  assert.ok(clearance >= 3, '키보드 초점 표시와 버전 선택 라벨에 여백이 필요합니다.');
  await capture(page, comparison, 'fixture-preset-history-narrow-dark.png');
  await button(history, '이 버전 복원').press('Enter');
  await text(manager(page), '버전 1을 새 버전 3으로 복원했습니다.').waitFor();
  const restored = (await presets(page)).find(({ id }) => id === original.id);
  assertPreset(restored, fixture.original);
  assert.equal(restored.version, 3);
  assert.equal(restored.restoredFrom, 1);
  assert.equal(restored.isDefault, true);
  assert.deepEqual((await presetVersions(page, original.id)).map(({ version, restoredFrom }) => [version, restoredFrom]),
    [[3, 1], [2, null], [1, null]]);
  assert.deepEqual(await presetVersion(page, original.id, 1), prior);
  return restored;
}

async function verifyArchive(page, restored) {
  await button(manager(page), '보관').press('Enter');
  await text(manager(page), '프리셋을 보관하고 기본 지정을 해제했습니다.').waitFor();
  const archived = (await presets(page)).find(({ id }) => id === restored.id);
  assert.equal(archived.archived, true);
  assert.equal(archived.isDefault, false);
  assert.equal(archived.version, restored.version);
  assert.ok(!(await requestPicker(page).locator('option').evaluateAll((options) => options.map(({ value }) => value)))
    .includes(`${restored.id}:3`));

  const freshId = await createNote(page, '보관 이후의 새 메모');
  assert.equal((await request(page, freshId)).presetId, null);
  await openDetails(writing(page));
  await openDetails(manager(page));
  await managePicker(page).selectOption(restored.id);
  await button(manager(page), '보관 해제').press('Enter');
  await button(manager(page), '기본값 지정').waitFor();
  await requestPicker(page).locator('option').filter({ hasText: `${restored.name} · v3` }).waitFor({ state: 'attached' });
  const unarchived = (await presets(page)).find(({ id }) => id === restored.id);
  assert.deepEqual(unarchived, { ...restored, isDefault: false });
  assert.equal((await request(page, freshId)).presetId, null);
}

async function run() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-presets-e2e-'));
  let app;
  try {
    await fs.mkdir(shots, { recursive: true });
    app = await launch(appBundle, profile);
    let page = await openWindow(app, profile);
    assert.equal(await app.evaluate(() => process.arch), 'arm64');
    await setFrame(app, page, 1080, 820, 'light');
    await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
    const original = await createDefaultPreset(page);
    const { saved, incidental } = await prepareSource(page, original);
    const pinnedId = await createNote(page, pinnedTitle);
    const pinned = await request(page, pinnedId);
    assert.equal(pinned.presetId, original.id);
    assert.equal(pinned.presetVersion, 1);
    await selectNote(page, sourceTitle, legacyId);
    const edited = await editPreset(page, original);
    assert.deepEqual(await request(page), saved);
    const { applied } = await verifyReuse(page, saved);
    const restored = await verifyHistory(app, page, original, edited);
    await verifyArchive(page, restored);
    assert.deepEqual(await request(page, pinnedId), pinned);
    assert.deepEqual(await request(page), applied);
    const savedPresets = await presets(page);

    await app.close();
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    await noteField(page).waitFor();
    await selectNote(page, pinnedTitle, pinnedId);
    await openDetails(writing(page));
    assert.match(await requestPicker(page).locator('option:checked').textContent(), /실행 기록 · v1 \(고정됨\)/);
    assert.deepEqual(await request(page, pinnedId), pinned);
    assert.deepEqual(await request(page), applied);
    assert.deepEqual(await presets(page), savedPresets);
    assert.equal((await note(page)).text, sourceText);
    const attachments = await page.evaluate((noteId) => window.devlog.attachments.list({ noteId }), legacyId);
    assert.deepEqual(attachments, [incidental.attachment]);
    assert.deepEqual(await page.evaluate(() => window.devlog.style.get({})), incidental.style);
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), []);
    console.log('원본 arm64 패키지에서 프리셋 한글 입력·검색·안전 재사용·이력 복원·보관·기존 글 고정·재실행 통과');
  } catch (error) {
    console.error(error);
    const page = app?.windows()[0];
    if (page) console.error(await page.locator('body').ariaSnapshot({ timeout: 2_000 }).catch(() => '창이 닫혔습니다.'));
    if (app && await fs.realpath(await app.evaluate(({app}) => app.getPath('userData'))) === await fs.realpath(profile))
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(() => {});
    throw error;
  } finally {
    await app?.close();
    await fs.rm(profile, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
