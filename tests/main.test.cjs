const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {Engine} = require('../desktop/main/engine.cjs');
const {registerAI} = require('../desktop/main/ai-ipc.cjs');

test('AI 호출 검증, 중복 생성 방지 및 실패 후 재시도', async () => {
  const handlers = new Map();
  const workers = [];
  const stop = registerAI((name, handler) => handlers.set(name, handler), () => {
    const pending = Promise.withResolvers();
    const worker = {request: () => pending.promise, stop() { this.stopped = true; }, ...pending};
    workers.push(worker);
    return worker;
  });
  const generate = handlers.get('ai.generate');
  const params = {provider:'future', model:'chosen', noteId:'legacy', revision:1, requestRevision:0};
  await assert.rejects(generate({...params, unexpected:true}), /INVALID_PARAMS/);
  assert.equal(workers.length, 0);

  const first = generate(params);
  await assert.rejects(generate(params), /AI_BUSY/);
  const usage = handlers.get('ai.usage')({});
  workers[1].resolve([]);
  assert.deepEqual(await usage, []);
  workers[0].reject(new Error('AI_NETWORK'));
  await assert.rejects(first, /AI_NETWORK/);
  assert.equal(workers[0].stopped, true);

  const retry = generate(params);
  workers[2].resolve({markdown:'초안'});
  assert.deepEqual(await retry, {markdown:'초안'});
  stop();
  assert.ok(workers.every(worker => worker.stopped));
});

test('실제 stdio 엔진과 재실행 시 저장된 원본 재조회', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'devlog-ipc-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const args = ['engine/main.py','--db',path.join(dir,'test.sqlite3')];
  const first = new Engine('python3',args);
  t.after(() => first.stop());
  assert.deepEqual(await first.request('system.health'), require('../contracts/fixtures/health.json').response.result);
  const text = '메모\n한글 입력';
  const saved = await first.request('notes.save',{text,expectedRevision:0});
  await assert.rejects(first.request('notes.save',{text:'충돌',expectedRevision:0}), /CONFLICT/);
  const next = new Engine('python3',args);
  t.after(() => next.stop());
  first.stop();
  assert.deepEqual(await next.request('notes.get'),saved);
  assert.equal((await next.request('drafts.preview',{revision:saved.revision})).provider,'mock');
});

test('단계 0 DB 마이그레이션과 Electron 허용 채널을 함께 검증한다', async t => {
  const {execFileSync} = require('node:child_process');
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const fixture = require('../contracts/fixtures/writing-upgrade.json');
  const dir = mkdtempSync(path.join(tmpdir(),'devlog-migrate-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const db = path.join(dir,'v0.sqlite');
  execFileSync('python3',['-c',[
    'import sqlite3, sys', 'db=sqlite3.connect(sys.argv[1])',
    'db.execute("CREATE TABLE working_note (id INTEGER PRIMARY KEY, text TEXT NOT NULL, revision INTEGER NOT NULL)")',
    'db.execute("INSERT INTO working_note VALUES(1,?,?)",(sys.argv[2],int(sys.argv[3])))','db.commit()'
  ].join('\n'),db,fixture.legacyInput.text,String(fixture.legacyInput.revision)]);
  const engine = new Engine('python3',['engine/main.py','--db',db]);
  t.after(() => engine.stop());
  const handlers = new Map();
  registerWriting((channel,fn) => handlers.set(channel,fn),engine);
  const key = {noteId:fixture.noteId};
  assert.deepEqual(await handlers.get('library.versions')(key),fixture.initialVersions);
  assert.deepEqual(await handlers.get('requests.get')(key),fixture.initialRequest);
  assert.deepEqual(await handlers.get('drafts.list')(key), []);
  assert.throws(() => handlers.get('drafts.get')({id:'missing',extra:true}), /INVALID_PARAMS/);
  assert.throws(() => handlers.get('drafts.save')({id:'missing',expectedRevision:0,markdown:'초안'}), /INVALID_PARAMS/);
  await assert.rejects(handlers.get('drafts.get')({id:'missing'}), /NOT_FOUND/);
  assert.throws(() => handlers.get('library.save')({...key,text:'잘못된 요청',expectedRevision:true}),/INVALID_PARAMS/);
  const fresh = await handlers.get('library.create')({});
  assert.notEqual(fresh.id,fixture.noteId);
  assert.deepEqual(await engine.request('notes.get'),fixture.legacyInput);
});
