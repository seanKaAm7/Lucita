const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const appBundle = path.join(root, 'release/mac-arm64/DevLog Agent.app');
const executable = 'Contents/MacOS/DevLog Agent';
const engine = 'Contents/Resources/engine/devlog-engine';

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

async function prepareFixture(directory) {
  const profile = path.join(directory, 'fixture-profile');
  const bundle = path.join(directory, 'DevLog Agent.app');
  await fs.cp(appBundle, bundle, { recursive: true, verbatimSymlinks: true });
  const fixtureEngine = path.join(bundle, engine);
  await fs.copyFile(path.join(__dirname, 'ai-engine-fixture.py'), fixtureEngine);
  await fs.chmod(fixtureEngine, 0o700);
  return { profile, launch: () => launch(bundle, profile, true) };
}

async function setTheme(page, mode) {
  await page.getByLabel('외관', { exact: true }).selectOption(mode);
  await page.waitForFunction((value) => getComputedStyle(document.documentElement).colorScheme === value, mode);
}

async function captureWithoutOverflow(page, filename, directory) {
  assert.ok(await page.evaluate(() => {
    const workspace = document.querySelector('.workspace:not([hidden])');
    return document.documentElement.scrollWidth <= innerWidth &&
      (!workspace || workspace.scrollWidth <= workspace.clientWidth);
  }), `${filename}에서 문서가 창 너비를 넘습니다.`);
  await page.screenshot({ path: path.join(directory, filename) });
}

module.exports = { root, appBundle, launch, openWindow, prepareFixture, setTheme, captureWithoutOverflow };
