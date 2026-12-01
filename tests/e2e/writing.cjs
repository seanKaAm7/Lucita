const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const exe = path.resolve('release/mac-arm64/DevLog Agent.app/Contents/MacOS/DevLog Agent');
const original = '이전 버전의 공부 기록\n참조와 복사 차이를 다시 살펴봤다.';
const shots = path.resolve('docs/design-review/stage1');
async function seed(profile) {
  const db = path.join(profile, 'devlog.sqlite3');
  const oldEngine = path.resolve('.devlog-local/stage0/DevLog Agent.app/Contents/Resources/engine/devlog-engine');
  let hasEngine = true;
  try { await fs.access(oldEngine); } catch { hasEngine = false; }
  if (hasEngine) {
    const output = execFileSync(oldEngine,['--db',db],{input:JSON.stringify({id:'seed',method:'notes.save',params:{text:original,expectedRevision:0}})+'\n',encoding:'utf8'});
    assert.deepEqual(JSON.parse(output).result,{text:original,revision:1});
  } else {
    // 깨끗한 체크아웃에서도 같은 단계 0 DB 형식으로 업데이트 경로를 재현한다.
    execFileSync('python3',['-c',[
      'import sqlite3,sys', 'db=sqlite3.connect(sys.argv[1])',
      'db.execute("CREATE TABLE working_note(id INTEGER PRIMARY KEY CHECK(id=1),text TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=0))")',
      'db.execute("INSERT INTO working_note VALUES(1,?,1)", (sys.argv[2],))','db.commit()'
    ].join('\n'),db,original]);
  }
  console.log('단계 0 원본 준비:', hasEngine ? '보존한 arm64 엔진' : '단계 0 합성 DB');
}
async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'devlog-upgrade-'));
  let app;
  const launch = () => _electron.launch({executablePath:exe,args:['--user-data-dir='+dir],timeout:30000});
  try {
    await fs.mkdir(shots,{recursive:true});
    await seed(dir);
    app = await launch();
    assert.equal(await fs.realpath(await app.evaluate(({app}) => app.getPath('userData'))),await fs.realpath(dir));
    let page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const edit = page.getByRole('textbox',{name:'메모',exact:true});
    const button = name => page.getByRole('button',{name,exact:true});
    await page.waitForFunction(text => document.querySelector('[aria-label="메모"]')?.value === text,original);
    const state = await page.evaluate(() => window.devlog.readNote({noteId:'legacy'}));
    assert.deepEqual(state,{id:'legacy',revision:1,text:original});
    await page.getByText('작성 요청',{exact:true}).first().click();
    await page.getByText('프리셋 관리',{exact:true}).first().click();
    await page.getByLabel('프리셋 이름',{exact:true}).fill('학습 기록');
    await page.getByLabel('작성 규칙',{exact:true}).fill('의문을 먼저 적는다.');
    await button('프리셋 저장').click();
    await button('기본값 지정').click();
    await button('기본값 해제').waitFor();
    await page.getByRole('navigation',{name:'내 메모'}).getByRole('button',{name:'새 글'}).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.value === '');
    const newText = '새 메모의 복사 실험';
    await edit.fill(newText);
    await page.getByText('로컬에 저장됨',{exact:true}).waitFor();
    await page.locator('details.writing-settings > summary').click();
    assert.match(await page.getByLabel('작성 프리셋',{exact:true}).locator('option:checked').textContent(), /학습 기록 · v1/);
    await page.getByLabel('꼭 담을 내용').fill('얕은 복사');
    await page.getByLabel('제외할 내용').fill('측정하지 않은 시간');
    await button('작성 요청 저장').click();
    await page.getByText('작성 요청을 저장했습니다.',{exact:true}).waitFor();
    await page.getByText('프리셋 관리',{exact:true}).click();
    await page.getByLabel('관리할 프리셋').selectOption({label:'학습 기록 · 기본'});
    await page.getByLabel('작성 규칙',{exact:true}).fill('예제를 먼저 적는다.');
    await button('프리셋 저장').click();
    await page.waitForFunction(() => document.querySelector('.writing-settings select')?.selectedOptions[0]?.textContent.includes('고정됨'));
    assert.equal(await page.locator('.pinned-rules').textContent(),'의문을 먼저 적는다.');
    await page.locator('.preset-manager > summary').click();
    await page.getByLabel('외관',{exact:true}).selectOption('light');
    await page.screenshot({path:path.join(shots,'writing-light.png')});
    await page.locator('details.writing-settings > summary').click();
    await button('모의 미리보기').click();
    assert.ok((await page.getByLabel('Markdown 원문').textContent()).includes(newText));
    await button('메모 편집').click();
    await page.getByRole('navigation',{name:'내 메모'}).getByRole('button',{name:original.split('\n')[0],exact:true}).click();
    await page.waitForFunction(t => document.querySelector('[aria-label="메모"]')?.value === t,original);
    await edit.fill('두 번째 원본');
    await page.getByText('로컬에 저장됨',{exact:true}).waitFor();
    await button('메모 이력').click();
    await page.getByLabel('저장 버전').selectOption('1');
    await page.waitForFunction(t => document.querySelector('[aria-label="저장된 메모 원문"]')?.textContent === t,original);
    await button('이 버전 복원').click();
    await page.waitForFunction(t => document.querySelector('[aria-label="메모"]')?.value === t,original);
    assert.equal((await page.evaluate(() => window.devlog.readNote({noteId:'legacy'}))).revision,3);
    await page.getByLabel('외관',{exact:true}).selectOption('dark');
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(560,580));
    await page.screenshot({path:path.join(shots,'library-narrow-dark.png')});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(t => document.querySelector('[aria-label="메모"]')?.value === t,original);
    assert.deepEqual((await page.evaluate(() => window.devlog.listVersions({noteId:'legacy'}))).map(v => v.revision),[3,2,1]);
    console.log('패키지 데이터 이전·다중 메모·프리셋 고정·원본 이력 복원·재실행 통과');
  } catch (error) {
    const page = app?.windows()[0];
    if (page) console.error(await page.locator("body").ariaSnapshot({timeout:2000}).catch(() => "창 종료"));
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(dir,{recursive:true,force:true});
  }
}
run().catch(e => {console.error(e);process.exitCode=1;});
