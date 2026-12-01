const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const appBundle = path.join(root, 'release/mac-arm64/DevLog Agent.app');
const executable = 'Contents/MacOS/DevLog Agent';
const engine = 'Contents/Resources/engine/devlog-engine';
const shots = path.join(root, 'docs/design-review/ai');
const sourceNote = '리스트 복사 실험\n바깥 리스트를 복사한 뒤 중첩 리스트를 바꿔 결과를 비교했다.';

const button = (page, name) => page.getByRole('button', { name, exact: true });
const text = (page, value) => page.getByText(value, { exact: true });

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
    const selection = { provider: 'gemini', model: 'fixture-manual-model' };
    assert.deepEqual(await page.evaluate((target) => window.devlog.ai.select(target), selection), selection);
    await assert.rejects(page.evaluate(() => window.devlog.ai.select({ provider: 'gemini', model: '' })), /INVALID_PARAMS/);

    await app.close();
    app = await launch(appBundle, profile);
    page = await openWindow(app, profile);
    assert.deepEqual(await page.evaluate(async () => (await window.devlog.ai.settings()).selection), selection);
    assert.deepEqual(await page.evaluate(() => window.devlog.ai.usage()), []);
  } finally {
    await app.close();
  }
  console.log('원본 패키지 AI 설정·선택 저장·사용량·재실행 IPC 검증 통과');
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

async function generate(page, label, model) {
  await text(page, `저장한 메모와 작성 조건을 ${label} · ${model}에 전송합니다.`).waitFor();
  await button(page, 'AI 초안 만들기').click();
  await page.getByRole('heading', { name: 'AI 초안', exact: true }).waitFor();
  assert.match(await page.getByLabel('AI 초안 Markdown 원문').textContent(), /합성 초안입니다/);
  assert.equal(await page.locator('.draft-metadata').textContent(), `${label} · ${model} · 원본 메모 버전 1`);
  await text(page, '원본 메모가 로컬에 저장됨').waitFor();
  await page.getByText('이 초안은 임시로 표시되며', { exact: false }).waitFor();
}

async function verifyOfflineUI(directory) {
  const profile = path.join(directory, 'fixture-profile');
  const bundle = path.join(directory, 'DevLog Agent.app');
  await fs.cp(appBundle, bundle, { recursive: true, verbatimSymlinks: true });
  const fixtureEngine = path.join(bundle, engine);
  await fs.copyFile(path.join(__dirname, 'ai-engine-fixture.py'), fixtureEngine);
  await fs.chmod(fixtureEngine, 0o700);
  await fs.mkdir(shots, { recursive: true });

  const app = await launch(bundle, profile, true);
  try {
    const page = await openWindow(app, profile);
    const editor = page.getByRole('textbox', { name: '메모', exact: true });
    await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
    await setTheme(page, 'light');
    await openSettings(page, true);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'AI 설정');
    await text(page, '등록된 키 없음').waitFor();
    await text(page, '아직 완료된 AI 초안 생성이 없습니다.').waitFor();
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
    await page.getByLabel('꼭 담을 내용').fill('얕은 복사');
    await page.getByLabel('제외할 내용').fill('측정하지 않은 시간');
    await button(page, '작성 요청 저장').click();
    await text(page, '작성 요청을 저장했습니다.').waitFor();
    await generate(page, 'OpenAI', 'fixture-text');
    await button(page, '메모 편집').click();
    assert.equal(await editor.inputValue(), sourceNote);

    await openSettings(page);
    await page.getByLabel('제공자', { exact: true }).selectOption('gemini');
    await saveKey(page, '키 등록', 'devlog-e2e-gemini');
    await checkConnection(page, ['fixture-gemini']);
    await saveModel(page, 'fixture-gemini');
    await button(page, '편집 화면으로').click();
    await setTheme(page, 'dark');
    await generate(page, 'Gemini', 'fixture-gemini');
    await page.screenshot({ path: path.join(shots, 'fixture-draft-dark.png') });
    assert.equal(await page.evaluate(async () => (await window.devlog.readNote({ noteId: 'legacy' })).text), sourceNote);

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
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(shots, 'fixture-settings-narrow-dark.png') });

    await button(page, '키 삭제').click();
    await button(page, '취소').click();
    await button(page, '연결 확인').waitFor();
    await button(page, '키 삭제').click();
    await button(page, '키 삭제 확인').click();
    await text(page, 'API 키를 키체인에서 삭제했어요.').waitFor();
    assert.deepEqual(await page.evaluate(async () => (await window.devlog.ai.settings()).providers.map(({ hasKey }) => hasKey)), [true, false]);
  } finally {
    await app.close();
  }
  console.log('복제 패키지 합성 키 등록·교체·삭제, 연결, 실제 메모 IPC, 생성 UI, 사용량 및 외관 검증 통과');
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
