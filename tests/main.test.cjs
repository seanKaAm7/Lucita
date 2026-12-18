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

  const rewrite = handlers.get('ai.rewrite');
  const selection = {id:'draft', blockId:'paragraph', expectedRevision:1,
    provider:'future', model:'chosen', instruction:'간결하게'};
  await assert.rejects(rewrite({...selection, instruction:'   '}), /INVALID_PARAMS/);
  await assert.rejects(rewrite({...selection, instruction:'가'.repeat(8001)}), /INVALID_PARAMS/);
  const first = generate(params);
  await assert.rejects(rewrite(selection), /AI_BUSY/);
  await assert.rejects(generate(params), /AI_BUSY/);
  const usage = handlers.get('ai.usage')({});
  workers[1].resolve([]);
  assert.deepEqual(await usage, []);
  workers[0].reject(new Error('AI_NETWORK'));
  await assert.rejects(first, /AI_NETWORK/);
  assert.equal(workers[0].stopped, true);

  const retry = rewrite(selection);
  await assert.rejects(generate(params), /AI_BUSY/);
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
  assert.throws(() => handlers.get('drafts.version')({id:'missing',revision:0}), /INVALID_PARAMS/);
  assert.throws(() => handlers.get('drafts.restore')({id:'missing',revision:1}), /INVALID_PARAMS/);
  assert.throws(() => handlers.get('drafts.save')({id:'missing',expectedRevision:0,markdown:'초안'}), /INVALID_PARAMS/);
  await assert.rejects(handlers.get('drafts.get')({id:'missing'}), /NOT_FOUND/);
  assert.throws(() => handlers.get('library.save')({...key,text:'잘못된 요청',expectedRevision:true}),/INVALID_PARAMS/);
  const getStyle = handlers.get('style.get');
  const saveStyle = handlers.get('style.save');
  const initialStyle = {version:0,rules:'',examples:[]};
  assert.deepEqual(await getStyle({}), initialStyle);
  assert.throws(() => getStyle({version:null}), /INVALID_PARAMS/);
  const style = {expectedVersion:0,rules:'먼저 질문을 적는다.',examples:['왜 이렇게 동작할까?']};
  assert.throws(() => saveStyle({...style,examples:Array(6).fill('예시')}), /INVALID_PARAMS/);
  assert.throws(() => saveStyle({...style,examples:['가'.repeat(2001)]}), /INVALID_PARAMS/);
  assert.deepEqual(await saveStyle(style), {version:1,rules:style.rules,examples:style.examples});
  assert.deepEqual(await getStyle({version:0}), initialStyle);
  assert.deepEqual(await handlers.get('style.versions')({}), [1,0]);
  const fresh = await handlers.get('library.create')({});
  assert.notEqual(fresh.id,fixture.noteId);
  assert.deepEqual(await engine.request('notes.get'),fixture.legacyInput);
});

test('블록 모드가 개행, 빈 줄, 닫히지 않은 코드와 지원 밖 구문을 보존한다', async () => {
  const {splitMarkdown} = await import('../desktop/renderer/markdown-blocks.ts');
  const fixture = require('../contracts/fixtures/attachment-blocks.json');
  for (const {markdown, types} of fixture.roundTrips) {
    const blocks = splitMarkdown(markdown);
    assert.deepEqual(blocks.map(block => block.type), types);
    assert.equal(blocks.map(block => block.text).join(''), markdown);
  }
});

test('앱과 엔진의 글 유형 선택지 및 선택 필드 허용 범위가 일치한다', () => {
  const {execFileSync} = require('node:child_process');
  const ARTICLE_TYPES = require('../contracts/schemas/writing.json').$defs.articleType.enum;
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const engineTypes = execFileSync('python3', ['-c',
    'import json, article_schema; print(json.dumps(article_schema.ARTICLE_TYPES))',
  ], {cwd:path.join(__dirname, '../engine'), encoding:'utf8'});
  assert.deepEqual(ARTICLE_TYPES, JSON.parse(engineTypes));

  const handlers = new Map();
  registerWriting((channel, handler) => handlers.set(channel, handler), {request: (_, params) => params});
  const create = handlers.get('presets.create');
  const save = handlers.get('requests.save');
  const preset = {name:'예제', rules:'질문에서 시작한다.'};
  const request = {noteId:'legacy', expectedRevision:0, mustInclude:'', exclude:'', instructions:'',
    presetId:null, presetVersion:null};
  assert.deepEqual(create(preset), preset);
  assert.deepEqual(save(request), request);
  for (const articleType of [null, ...ARTICLE_TYPES]) {
    assert.equal(create({...preset, articleType}).articleType, articleType);
    assert.equal(save({...request, articleType}).articleType, articleType);
  }
  assert.equal(save({...request, articleType:'auto'}).articleType, 'auto');
  assert.throws(() => create({...preset, articleType:'auto'}), /INVALID_PARAMS/);
  assert.throws(() => create({name:'필수 필드 누락', articleType:'TIL'}), /INVALID_PARAMS/);
  assert.throws(() => save({...request, articleType:'미등록'}), /INVALID_PARAMS/);
  assert.throws(() => save({...request, articleType:'TIL', extra:true}), /INVALID_PARAMS/);
});

test('원본 범위와 확인 요청의 중첩된 필드를 IPC와 엔진에서 검증한다', async t => {
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const {text, constraints} = require('../contracts/fixtures/writing-constraints.json');
  const dir = mkdtempSync(path.join(tmpdir(), 'devlog-constraints-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const engine = new Engine('python3', ['engine/main.py', '--db', path.join(dir, 'test.sqlite3')]);
  t.after(() => engine.stop());
  const handlers = new Map();
  registerWriting((name, handler) => handlers.set(name, handler), engine);
  const save = handlers.get('requests.save');
  const review = handlers.get('drafts.reviewConstraint');
  const request = {noteId:'legacy', expectedRevision:0, mustInclude:'', exclude:'', instructions:'',
    presetId:null, presetVersion:null, constraints};
  const literal = constraints[1];
  for (const invalid of [
    Array(33).fill(literal), [{...literal, extra:false}], [{...literal, text:'가'.repeat(8001)}],
    [{...literal, kind:'unknown'}], [{...literal, range:{start:-1,end:8}}],
    [{...literal, range:{start:0,end:9, extra:0}}], [{...literal, range:{start:true,end:10}}],
    [{...literal, range:{start:0,end:100001}}], [null], null,
  ]) assert.throws(() => save({...request, constraints:invalid}), /INVALID_PARAMS/);
  const params = {id:'unknown', constraintId:'meaning', expectedRevision:1, expectedReviewRevision:0,
    action:'confirm', blockId:'abc'};
  for (const invalid of [{action:'skip'}, {blockId:''}, {expectedRevision:0}, {expectedReviewRevision:null},
    {extra:1}]) assert.throws(() => review({...params,...invalid}), /INVALID_PARAMS/);
  await assert.rejects(review(params), /NOT_FOUND/);
  await handlers.get('library.save')({noteId:'legacy', expectedRevision:0, text});
  assert.deepEqual((await save(request)).constraints, constraints);
  const snapshot = await handlers.get('requests.snapshot')({noteId:'legacy', noteRevision:1, requestRevision:1});
  assert.deepEqual(snapshot.constraints, constraints);
  await assert.rejects(save({...request, expectedRevision:1, constraints:[literal,literal]}), /INVALID_PARAMS/);
  assert.deepEqual((await handlers.get('library.get')({noteId:'legacy'})).text, text);
});

test('프리셋 이력과 재사용 경로는 허용한 필드만 받으며 고정 버전의 규칙을 가려서 복사한다', async t => {
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const fixture = require('../contracts/fixtures/preset-reuse.json');
  const dir = mkdtempSync(path.join(tmpdir(),'devlog-preset-ipc-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const engine = new Engine('python3', ['engine/main.py','--db',path.join(dir,'test.sqlite3')]);
  t.after(() => engine.stop());
  const handlers = new Map();
  registerWriting((channel, handler) => handlers.set(channel,handler), engine);
  const method = name => handlers.get('presets.' + name);
  const noteId = 'legacy';
  const {original, edited, oneOffType, privateText, preview, copy} = fixture;
  const create = method('create');
  assert.throws(() => create({...original,description:'가'.repeat(501)}), /INVALID_PARAMS/);
  assert.throws(() => create({...original,createdAt:123}), /INVALID_PARAMS/);
  const preset = await create(original);
  const {id} = preset;
  const request = await handlers.get('requests.save')({
    noteId,expectedRevision:0,mustInclude:'직접 관찰한 사실',exclude:'확인하지 않은 경험',instructions:'이 글에만 적용',
    presetId:id,presetVersion:1,articleType:oneOffType,constraints:[{id:'private',kind:'exclude',text:privateText,range:null}],
  });
  await method('edit')({...edited, id, expectedVersion:1});
  const source = {noteId,expectedRevision:request.revision};
  const reuse = method('saveFromWritingSettings');
  for (const extra of [{includeRules:1}, {includeArticleType:null}, {noteId:''}, {rules:'교체할 내용'},
      {instructions:'글별 요청'}, {constraints:[]}, {key:'fixture'}, {attachments:[]}, {text:'원본'}]) {
    assert.throws(() => reuse({...source,...copy,...extra}), /INVALID_PARAMS/);
  }
  assert.throws(() => method('version')({id,version:0}), /INVALID_PARAMS/);
  assert.throws(() => method('versions')({id,version:1}), /INVALID_PARAMS/);
  assert.throws(() => method('restore')({id,version:1}), /INVALID_PARAMS/);
  assert.deepEqual(await method('previewFromWritingSettings')(source), preview);
  const saved = await reuse({...source,...copy});
  assert.notEqual(saved.id, id);
  assert.deepEqual({rules:saved.rules,articleType:saved.articleType}, preview);
  assert.equal(saved.description, '');
  assert.deepEqual((await method('versions')({id})).map(item => item.version), [2,1]);
  const first = await method('version')({id,version:1});
  assert.equal(first.description, original.description);
  const restored = await method('restore')({id, expectedVersion:2, version:1});
  assert.equal(restored.restoredFrom, 1);
  assert.equal(restored.version, 3);
  assert.equal(restored.rules, original.rules);
  assert.deepEqual(await handlers.get('requests.get')({noteId}), request);
  assert.deepEqual(await engine.request('ai.usage'), []);
});

test('파일 선택과 드롭이 동일한 바이트를 엔진으로 전달한다', async t => {
  const fs = require('node:fs');
  const {registerAttachments} = require('../desktop/main/attachment-ipc.cjs');
  const {attachment} = require('../contracts/fixtures/attachment-blocks.json');
  const folder = mkdtempSync(path.join(tmpdir(), 'devlog-attachment-'));
  t.after(() => rmSync(folder, {recursive:true, force:true}));
  const target = path.join(folder, attachment.originalName);
  const bytes = Buffer.from(attachment.text);
  fs.writeFileSync(target, bytes);
  const handlers = new Map();
  registerAttachments((name, fn) => handlers.set(name, fn), {request: (method, params) => ({method, params})},
    async () => ({canceled:false, filePaths:[target]}));
  const picked = await handlers.get('attachments.pick')({noteId:'legacy'});
  const dropped = handlers.get('attachments.add')({noteId:'legacy',originalName:attachment.originalName,bytes});
  assert.deepEqual(picked, dropped);
  assert.deepEqual(picked, {method:'attachments.import', params:{
    noteId:'legacy', originalName:attachment.originalName, dataBase64:bytes.toString('base64')
  }});
  assert.throws(() => handlers.get('attachments.add')({noteId:'legacy',originalName:'../x',bytes}), /INVALID_PARAMS/);
});
