const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const executablePath = path.join(root, 'release/mac-arm64/DevLog Agent.app/Contents/MacOS/DevLog Agent');
const shots = path.join(root, '.devlog-local/e2e/appearance');
const noteText = '외관 설정 합성 검수\n색을 전환해도 메모와 초안의 내용은 유지된다.';
const markdown = '# 외관 설정 합성 초안\n\n테마 적용과 취소를 검수한다.\n';
const unsaved = markdown + '\n저장하지 않은 합성 문장입니다.\n';
const editorSettings = { font: 'mono', size: 19, lineHeight: 1.8, width: 680, density: 'compact' };
const light = { accent: '#315747', paper: '#fbf4df' };
const dark = { accent: '#b9d4c2', paper: '#181f1c' };
const firstName = '합성 낮 편집';
const copiedName = '합성 저녁 편집';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const label = (scope, name) => scope.getByLabel(name, { exact: true });
const text = (scope, value) => scope.getByText(value, { exact: true });
const draftEditor = (page) => page.getByRole('textbox', { name: 'AI 초안 Markdown 원문', exact: true });

function seedProfile(profile) {
  const setup = [
    'import json, sqlite3, sys',
    'from contextlib import closing',
    'sys.path.insert(0, sys.argv[1])',
    'import main, writing, drafts, ai_service',
    'fixture = json.load(sys.stdin)',
    'with closing(sqlite3.connect(sys.argv[2])) as db:',
    '    main.initialize_database(db)',
    '    note = main.invoke(db, "library.save", {"noteId": "legacy", "text": fixture["note"], "expectedRevision": 0})',
    '    with db:',
    '        db.execute("BEGIN IMMEDIATE")',
    '        snapshot = writing.snapshot_request(db, note["id"], note["revision"], 0)["snapshotId"]',
    '        draft_id = drafts.create(db, note["id"], snapshot, "openai", "appearance-fixture", fixture["markdown"])',
    '        ai_service.record_usage(db, "openai", {"model": "appearance-fixture", "inputTokens": 6, "outputTokens": 3, "totalTokens": 9}, snapshot)',
    '    print(json.dumps({"note": note, "draft": drafts.get_draft(db, draft_id), "usage": ai_service.usage(db)}, ensure_ascii=False))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-c', setup, path.join(root, 'engine'), path.join(profile, 'devlog.sqlite3')], {
    input: JSON.stringify({ note: noteText, markdown }), encoding: 'utf8', timeout: 10_000,
  }));
}

function appearance(page) {
  return page.evaluate(() => window.devlog.appearance.get());
}

async function openWindow(app, profile) {
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await fs.realpath(profile));
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
  return page;
}

async function openDraft(page) {
  await button(page, '저장된 초안').press('Enter');
  await page.getByRole('list', { name: '저장된 초안 목록' }).getByRole('button', { name: /appearance-fixture/ }).click();
  await draftEditor(page).waitFor();
  assert.equal(await draftEditor(page).inputValue(), markdown);
  assert.equal(await text(page, '생성 정보').count(), 0);
}

async function openThemeSettings(page) {
  await button(page, '테마 설정').press('Enter');
  await page.getByRole('heading', { name: '테마 설정', exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === '테마 설정');
  await label(page, '테마').waitFor();
}

async function setMode(page, mode) {
  await label(page, '외관').selectOption(mode);
  await page.waitForFunction(async (selected) => getComputedStyle(document.documentElement).colorScheme === selected &&
    (await window.devlog.getTheme()) === selected, mode);
}

async function verifyDraftAndUsage(page, seeded) {
  assert.equal(seeded.draft.generation, null);
  assert.deepEqual(seeded.draft.writingContext, {
    articleType: null, presetArticleType: null, presetName: null, presetVersion: null, presetRules: null, styleVersion: 0,
  });
  assert.deepEqual(await page.evaluate((id) => window.devlog.drafts.get({ id }), seeded.draft.id), seeded.draft);
  assert.deepEqual(await page.evaluate(() => window.devlog.readNote({ noteId: 'legacy' })), seeded.note);
  assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), seeded.usage);
}

async function openPaletteDetails(page, palette) {
  await label(page, '팔레트').selectOption(palette);
  const paper = label(page, '편집 표면 HEX');
  if (!await paper.isVisible()) await text(page, '세부 색상').press('Enter');
  await paper.waitFor();
}

async function rejectInvalidContrast(page, before) {
  const ink = await label(page, '본문 글자 HEX').inputValue();
  await label(page, '편집 표면 HEX').fill(ink);
  const validation = page.getByRole('list', { name: '테마 검증 결과', exact: true });
  await validation.waitFor();
  assert.match(await validation.innerText(), /대비가 4\.5:1보다 낮아요/);
  assert.equal(await button(page, '적용').isDisabled(), true);
  assert.deepEqual(await appearance(page), before);
}

async function setPalette(page, values) {
  await label(page, '강조색 HEX').fill(values.accent);
  await label(page, '편집 표면 HEX').fill(values.paper);
  const preview = page.getByRole('region', { name: '실시간 미리보기', exact: true }).locator('.theme-sample');
  assert.deepEqual(await preview.evaluate((sample) => {
    const style = getComputedStyle(sample);
    return { accent: style.getPropertyValue('--accent').trim(), paper: style.getPropertyValue('--paper').trim() };
  }), values);
}

async function setEditor(page, values) {
  await label(page, '편집기 글꼴').selectOption(values.font);
  await label(page, '글자 크기').fill(String(values.size));
  await label(page, '줄간격').fill(String(values.lineHeight));
  await label(page, '본문 너비').fill(String(values.width));
  await label(page, 'UI 밀도').selectOption(values.density);
}

async function applyToDraft(page, expectedText = unsaved) {
  await page.getByRole('button', { name: '적용', exact: true, disabled: false }).press('Enter');
  await text(page, '테마를 적용했어요.').waitFor();
  assert.equal(await draftEditor(page).inputValue(), expectedText);
  return appearance(page);
}

async function capture(page, filename) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `${filename}에서 문서가 창 너비를 넘습니다.`);
  await page.screenshot({ path: path.join(shots, filename) });
}

function verifySavedTheme(theme, name, expectedLight, expectedDark = null) {
  assert.equal(theme.name, name);
  assert.deepEqual(theme.editor, editorSettings);
  assert.deepEqual({ accent: theme.light.accent, paper: theme.light.paper }, expectedLight);
  if (expectedDark) assert.deepEqual({ accent: theme.dark.accent, paper: theme.dark.paper }, expectedDark);
}

async function createCustomTheme(page, before) {
  await openThemeSettings(page);
  await button(page, '새 테마').press('Enter');
  await label(page, '테마 이름').fill(firstName);
  await openPaletteDetails(page, 'light');
  await rejectInvalidContrast(page, before);
  await setPalette(page, light);
  await setEditor(page, editorSettings);
  const applied = await applyToDraft(page);
  assert.equal(applied.revision, before.revision + 1);
  assert.equal(applied.themes.length, 1);
  const theme = applied.themes[0];
  verifySavedTheme(theme, firstName, light);
  assert.equal(applied.activeId, theme.id);
  return applied;
}

async function verifyCancel(page, applied) {
  await openThemeSettings(page);
  await label(page, '테마 이름').fill('취소할 합성 이름');
  await label(page, '강조색 HEX').fill('#284431');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), light.accent);
  await button(page, '취소').press('Enter');
  await page.waitForFunction(() => document.activeElement?.textContent === '테마 설정');
  assert.equal(await draftEditor(page).inputValue(), unsaved);
  assert.deepEqual(await appearance(page), applied);
}

async function duplicateTheme(page, applied) {
  await openThemeSettings(page);
  await button(page, '테마 복제').press('Enter');
  await label(page, '테마 이름').fill(copiedName);
  await openPaletteDetails(page, 'dark');
  await setPalette(page, dark);
  const duplicated = await applyToDraft(page);
  assert.equal(duplicated.themes.length, 2);
  const original = duplicated.themes.find(({ id }) => id === applied.activeId);
  const copy = duplicated.themes.find(({ id }) => id === duplicated.activeId);
  assert.deepEqual(original, applied.themes[0]);
  assert.notEqual(copy.id, original.id);
  verifySavedTheme(copy, copiedName, light, dark);
  return { original, copy };
}

async function activateTheme(page, theme) {
  await openThemeSettings(page);
  await label(page, '테마').selectOption(theme.id);
  const active = await applyToDraft(page);
  assert.equal(active.activeId, theme.id);
  assert.deepEqual(active.themes.find(({ id }) => id === theme.id), theme);
  return active;
}

async function verifyEditorStyle(page, paper, settings, accent) {
  await page.waitForFunction(({ paper, settings, accent }) => {
    const field = document.querySelector('[aria-label="AI 초안 Markdown 원문"]');
    const style = field && getComputedStyle(field);
    const root = document.documentElement;
    const theme = getComputedStyle(root);
    return style && style.backgroundColor === paper && style.fontSize === `${settings.size}px` &&
      theme.getPropertyValue('--accent').trim() === accent &&
      theme.getPropertyValue('--editor-line-height').trim() === String(settings.lineHeight) &&
      theme.getPropertyValue('--editor-width').trim() === `${settings.width}px` && root.dataset.uiDensity === settings.density;
  }, { paper, settings, accent });
}

async function run() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-appearance-e2e-'));
  let app;
  const launch = () => _electron.launch({ executablePath, args: [
    `--user-data-dir=${profile}`, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
  ], timeout: 30_000 });

  try {
    const seeded = seedProfile(profile);
    await fs.mkdir(shots, { recursive: true });
    app = await launch();
    let page = await openWindow(app, profile);
    await openDraft(page);
    await setMode(page, 'light');
    const editor = draftEditor(page);
    await editor.fill(unsaved);
    await text(page, '복구용으로 자동 저장됨').waitFor();
    assert.equal((await page.evaluate(id => window.devlog.drafts.getAutosave({ id }), seeded.draft.id)).copy.markdown, unsaved);

    const baseline = await appearance(page);
    assert.equal(baseline.activeId, 'editorial');
    assert.deepEqual(baseline.themes, []);
    const applied = await createCustomTheme(page, baseline);
    const invalidTheme = { ...applied.themes[0], light: { ...applied.themes[0].light, paper: applied.themes[0].light.ink } };
    await assert.rejects(page.evaluate((request) => window.devlog.appearance.save(request), {
      expectedRevision: applied.revision, activeId: applied.activeId, themes: [invalidTheme],
    }), /INVALID_PARAMS/);
    assert.deepEqual(await appearance(page), applied);
    await verifyEditorStyle(page, 'rgb(251, 244, 223)', editorSettings, light.accent);
    await verifyCancel(page, applied);
    const { original, copy } = await duplicateTheme(page, applied);
    await activateTheme(page, original);
    await openThemeSettings(page);
    await openPaletteDetails(page, 'light');
    await page.getByRole('region', { name: '실시간 미리보기', exact: true }).waitFor();
    await capture(page, 'fixture-appearance-light.png');
    await button(page, '취소').press('Enter');

    const active = await activateTheme(page, copy);
    await setMode(page, 'dark');
    await verifyEditorStyle(page, 'rgb(24, 31, 28)', editorSettings, dark.accent);
    assert.equal(await editor.inputValue(), unsaved);
    await verifyDraftAndUsage(page, seeded);
    await button(page, '변경 취소').press('Enter');
    await button(page, '변경 취소').waitFor({ state: 'hidden' });
    assert.equal((await page.evaluate(id => window.devlog.drafts.getAutosave({ id }), seeded.draft.id)).copy, null);
    assert.equal(await editor.inputValue(), markdown);

    await app.close();
    app = await launch();
    page = await openWindow(app, profile);
    await openDraft(page);
    assert.equal(await label(page, '외관').inputValue(), 'dark');
    assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'dark');
    assert.deepEqual(await appearance(page), active);
    await verifyEditorStyle(page, 'rgb(24, 31, 28)', editorSettings, dark.accent);

    await openThemeSettings(page);
    await openPaletteDetails(page, 'dark');
    assert.equal(await label(page, '테마 이름').inputValue(), copiedName);
    assert.equal(await label(page, '강조색 HEX').inputValue(), dark.accent);
    assert.equal(await label(page, '편집 표면 HEX').inputValue(), dark.paper);
    assert.equal(await label(page, '편집기 글꼴').inputValue(), editorSettings.font);
    assert.equal(await label(page, '글자 크기').inputValue(), String(editorSettings.size));
    assert.equal(await label(page, '줄간격').inputValue(), String(editorSettings.lineHeight));
    assert.equal(await label(page, '본문 너비').inputValue(), String(editorSettings.width));
    assert.equal(await label(page, 'UI 밀도').inputValue(), editorSettings.density);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(560, 700));
    await page.waitForFunction(() => innerWidth <= 560);
    await capture(page, 'fixture-appearance-narrow-dark.png');

    await button(page, '초기화').press('Enter');
    assert.equal(await label(page, '강조색 HEX').inputValue(), '#a0b8dc');
    assert.equal(await label(page, '글자 크기').inputValue(), '16');
    assert.equal(await label(page, '테마 이름').inputValue(), copiedName);
    await button(page, '취소').press('Enter');
    assert.deepEqual(await appearance(page), active);
    await openThemeSettings(page);
    await label(page, '테마').selectOption('editorial');
    const sample = page.locator('.theme-sample-editor');
    assert.equal(await sample.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(40, 42, 45)');
    await label(page, '테마').selectOption(copy.id);

    await button(page, '테마 삭제').press('Enter');
    await button(page, '삭제 취소').press('Enter');
    assert.deepEqual(await appearance(page), active);
    await button(page, '테마 삭제').press('Enter');
    await button(page, '삭제 확인').press('Enter');
    const removed = await applyToDraft(page, markdown);
    assert.equal(removed.activeId, baseline.activeId);
    assert.deepEqual(removed.themes, [original]);
    assert.equal(await label(page, '외관').inputValue(), 'dark');
    const restoredStyle = await draftEditor(page).evaluate(field => {
      const style = getComputedStyle(field);
      return [style.backgroundColor, style.fontSize, document.documentElement.style.getPropertyValue('--accent')];
    });
    assert.deepEqual(restoredStyle, ['rgb(40, 42, 45)', '15px', '']);
    await verifyDraftAndUsage(page, seeded);
    console.log('원본 arm64 패키지 사용자 테마 생성·복제·대비 거절·취소·재실행·기본 복원·초안 및 사용량 보존 검증 통과');
  } finally {
    if (app) {
      await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
      await app.close();
    }
    await fs.rm(profile, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
