const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const executablePath = path.resolve('release/mac-arm64/DevLog Agent.app/Contents/MacOS/DevLog Agent');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-profile-'));
  const shots = path.resolve('.devlog-local/e2e/writing');
  const note = '파이썬 리스트 복사\n\na = b로 대입하면 두 이름이 같은 리스트를 가리킨다.\nb.copy()로 복사한 뒤 중첩 리스트가 어떻게 바뀌는지 다음에 확인해 보자.';
  const launch = () => _electron.launch({executablePath,args:['--user-data-dir=' + dir],timeout:30000});
  let app;
  try {
    await fs.mkdir(shots,{recursive:true});
    app = await launch();
    const profile = await app.evaluate(({app}) => app.getPath('userData'));
    assert.equal(await fs.realpath(profile), await fs.realpath(dir));
    let page = await app.firstWindow();
    const editor = page.getByRole('textbox',{name:'메모'});
    await page.waitForFunction(() => document.querySelector('textarea')?.readOnly === false);
    assert.equal(await editor.inputValue(), '');
    const theme = page.getByLabel('외관');
    await theme.selectOption('light');
    await editor.fill(note);
    await page.getByText('로컬에 저장됨',{exact:true}).waitFor();
    await page.screenshot({path:path.join(shots,'editor-light.png')});
    await theme.selectOption('dark');
    await page.getByRole('button',{name:'모의 미리보기'}).click();
    assert.ok((await page.getByLabel('Markdown 원문').textContent()).includes(note));
    await page.screenshot({path:path.join(shots,'preview-dark.png')});
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(560,580));
    await page.getByRole('button',{name:'메모 편집'}).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.screenshot({path:path.join(shots,'editor-narrow.png')});
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => document.querySelector('textarea')?.readOnly === false);
    assert.equal(await page.getByLabel('메모',{exact:true}).inputValue(), note);
    assert.equal(await page.getByLabel('외관').inputValue(), 'dark');
    assert.equal(await app.evaluate(({nativeTheme}) => nativeTheme.themeSource), 'dark');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    await page.getByLabel('외관').selectOption('system');
    console.log('패키징 앱 저장·재실행 복구·미리보기·외관·좁은 창 검증 통과');
  } finally {
    if (app) await app.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
}
run().catch(error => {console.error(error);process.exitCode = 1;});
