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

test('프리셋 적용 범위와 고정 버전을 확인하고 생성·부분 수정과 겹친 호출을 막는다', async () => {
  const {request, proposal} = require('../contracts/fixtures/preset-application.json');
  const handlers = new Map();
  const calls = [];
  const stop = registerAI((channel, handler) => handlers.set(channel, handler), () => ({
    request(method, params, timeout) {
      const pending = Promise.withResolvers();
      calls.push({method, params, timeout, pending});
      return pending.promise;
    },
    stop() {},
  }));
  const apply = handlers.get('ai.applyPreset');
  for (const field of Object.keys(request)) {
    const incomplete = {...request};
    delete incomplete[field];
    await assert.rejects(apply(incomplete), /INVALID_PARAMS/);
  }
  for (const override of [
    {id:''}, {expectedRevision:0}, {presetId:null}, {presetVersion:true}, {presetVersion:0},
    {presetVersion:1.25}, {presetVersion:Number.MAX_SAFE_INTEGER+1}, {requestRevision:-1}, {requestRevision:true},
    {blockId:''}, {blockId:false},
    {blockId:['one']}, {presetRules:'별도 규칙'}, {markdown:'보내면 안 되는 본문'}, {provider:''}, {model:' '},
  ]) await assert.rejects(apply({...request,...override}), /INVALID_PARAMS/);
  assert.equal(calls.length, 0);
  const {id, provider, model, expectedRevision} = request;
  const single = {...request, blockId:'first'};
  const all = apply(request);
  await assert.rejects(apply(single), /AI_BUSY/);
  await assert.rejects(handlers.get('ai.generate')({provider, model, noteId:'legacy', revision:1, requestRevision:0}), /AI_BUSY/);
  await assert.rejects(handlers.get('ai.rewrite')({provider, model, id, expectedRevision, blockId:'first', instruction:'짧게'}), /AI_BUSY/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'ai.applyPreset');
  assert.deepEqual(calls[0].params, request);
  assert.ok(calls[0].timeout > 90000);
  calls[0].pending.resolve(proposal);
  assert.deepEqual(await all, proposal);
  const block = apply(single);
  assert.deepEqual(calls[1].params, single);
  calls[1].pending.reject(new Error('NO_CHANGES'));
  await assert.rejects(block, /NO_CHANGES/);
  const retry = apply(single);
  calls[2].pending.resolve({...proposal,blockId:'first',changes:proposal.changes.slice(0,1)});
  assert.equal((await retry).changes.length, 1);
  stop();
});

test('프리셋 수락·취소는 저장된 제안 ID로만 실행한다', () => {
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const {request, proposal} = require('../contracts/fixtures/preset-application.json');
  const handlers = new Map();
  registerWriting((channel, handler) => handlers.set(channel, handler), {request: (method, params) => ({method, params})});
  const rejectParams = {id:request.id, proposalId:proposal.id};
  const {id, expectedRevision, presetId, presetVersion} = request;
  const preview = handlers.get('drafts.previewPreset');
  const previewParams = {id, expectedRevision, presetId, presetVersion};
  assert.deepEqual(preview(previewParams), {method:'drafts.previewPreset',params:previewParams});
  for (const override of [{id:''}, {presetId:null}, {presetVersion:0}, {model:'invalid'}, {expectedRevision:0}])
    assert.throws(() => preview({...previewParams,...override}), /INVALID_PARAMS/);
  const acceptParams = {...rejectParams, expectedRevision:proposal.baseRevision};
  const accept = handlers.get('drafts.acceptPreset');
  const reject = handlers.get('drafts.rejectPreset');
  assert.deepEqual(accept(acceptParams), {method:'drafts.acceptPreset',params:acceptParams});
  assert.deepEqual(reject(rejectParams), {method:'drafts.rejectPreset',params:rejectParams});
  for (const override of [{id:''}, {proposalId:null}, {proposalId:'x'.repeat(65)}, {changes:proposal.changes}]) {
    assert.throws(() => accept({...acceptParams,...override}), /INVALID_PARAMS/);
    assert.throws(() => reject({...rejectParams,...override}), /INVALID_PARAMS/);
  }
  assert.throws(() => accept({...acceptParams,expectedRevision:0}), /INVALID_PARAMS/);
  assert.throws(() => accept(rejectParams), /INVALID_PARAMS/);
  assert.throws(() => reject(acceptParams), /INVALID_PARAMS/);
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

test('초안 자동 저장의 본문, 범위와 버전 필드를 IPC에서 검증한다', () => {
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const {first} = require('../contracts/fixtures/draft-autosave.json');
  const handlers = new Map();
  registerWriting((name, handler) => handlers.set(name, handler), {request: (_, params) => params});
  const read = handlers.get('drafts.getAutosave');
  const autosave = handlers.get('drafts.autosave');
  const clear = handlers.get('drafts.clearAutosave');
  const {id, expectedRevision, expectedAutosaveVersion, blockId, markdown} = first;
  assert.deepEqual(read({id}), {id});
  assert.deepEqual(autosave(first), first);
  assert.deepEqual(autosave({...first, markdown:'', blockId:null}).markdown, '');
  assert.deepEqual(clear({id, expectedAutosaveVersion}), {id, expectedAutosaveVersion});
  assert.throws(() => read(first), /INVALID_PARAMS/);
  assert.throws(() => clear({id}), /INVALID_PARAMS/);
  assert.throws(() => clear({id, expectedAutosaveVersion, markdown}), /INVALID_PARAMS/);
  for (const field of Object.keys(first)) {
    const partial = {...first};
    delete partial[field];
    assert.throws(() => autosave(partial), /INVALID_PARAMS/);
  }
  for (const override of [{expectedRevision:0}, {blockId:''}, {markdown:'가'.repeat(200001)}, {savedAt:1}])
    assert.throws(() => autosave({...first,...override}), /INVALID_PARAMS/);
  for (const [name, params] of [
    ['drafts.save', {id, expectedRevision, markdown}],
    ['drafts.saveBlock', {id, expectedRevision, blockId, text:'직접 편집'}],
  ]) {
    const save = handlers.get(name);
    assert.deepEqual(save(params), params);
    assert.equal(save({...params, expectedAutosaveVersion}).expectedAutosaveVersion, 0);
    for (const invalid of [-1, 1.5, true, null, Number.MAX_SAFE_INTEGER + 1]) {
      const override = {expectedAutosaveVersion:invalid};
      assert.throws(() => save({...params,...override}), /INVALID_PARAMS/);
      assert.throws(() => autosave({...first,...override}), /INVALID_PARAMS/);
      assert.throws(() => clear({id,...override}), /INVALID_PARAMS/);
    }
  }
});

test('두 엔진이 동시에 자동 저장해도 한 편집만 반영하고 늦은 삭제와 수동 저장은 거절한다', async t => {
  const {execFileSync} = require('node:child_process');
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const fixture = require('../contracts/fixtures/draft-autosave.json');
  const dir = mkdtempSync(path.join(tmpdir(), 'devlog-autosave-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const db = path.join(dir, 'fixture.sqlite3');
  const id = execFileSync('python3', ['-c', [
    'import sqlite3, sys, drafts, main, writing',
    'db = sqlite3.connect(sys.argv[1])',
    'main.initialize_database(db)',
    'with db:',
    '    snapshot = writing.snapshot_request(db, "legacy", 0, 0)',
    '    print(drafts.create(db, "legacy", snapshot["snapshotId"], "fixture", "offline", "# 얕은 복사\\r\\n\\r\\n처음 기록"))',
  ].join('\n'), db], {cwd:path.join(__dirname, '../engine'), encoding:'utf8'}).trim();
  function openClient() {
    const engine = new Engine('python3', ['engine/main.py', '--db', db]);
    t.after(() => engine.stop());
    const handlers = new Map();
    registerWriting((name, handler) => handlers.set(name, handler), engine);
    return (method, params = {id}) => handlers.get('drafts.' + method)(params);
  }
  const a = openClient();
  const b = openClient();
  const original = await a('get');
  assert.deepEqual(await b('getAutosave'), fixture.initial);
  const first = {...fixture.first, id, blockId:original.blocks[1].id};
  const results = await Promise.allSettled([
    a('autosave', first), b('autosave', {...first, markdown:fixture.edited}),
  ]);
  assert.equal(results.filter(({status}) => status === 'fulfilled').length, 1);
  assert.match(results.find(({status}) => status === 'rejected').reason.message, /CONFLICT/);
  const recovered = await a('getAutosave');
  assert.deepEqual(recovered, results.find(({status}) => status === 'fulfilled').value);
  assert.equal(recovered.version, 1);
  assert.equal(recovered.copy.markdown, results[0].status === 'fulfilled' ? first.markdown : fixture.edited);
  assert.equal(recovered.copy.blockId, first.blockId);
  assert.equal(recovered.copy.baseRevision, 1);
  assert.ok(Number.isInteger(recovered.copy.savedAt));
  await assert.rejects(b('clearAutosave', {id, expectedAutosaveVersion:0}), /CONFLICT/);
  await assert.rejects(a('save', {id, expectedRevision:1, expectedAutosaveVersion:0, markdown:'이전 창'}), /CONFLICT/);
  assert.deepEqual(await b('get'), original);
  assert.deepEqual(await b('getAutosave'), recovered);
  const saved = await b('save', {id, expectedRevision:1, expectedAutosaveVersion:1, markdown:recovered.copy.markdown});
  assert.equal(saved.revision, 2);
  assert.equal(saved.markdown, recovered.copy.markdown);
  assert.deepEqual(await a('getAutosave'), fixture.cleared);
  await assert.rejects(a('autosave', first), /CONFLICT/);
  assert.equal((await a('versions')).length, 2);
});

test('검수 IPC는 버전과 경험별 확인만 받아들이고 외부 판정이나 근거는 받지 않는다', () => {
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const {review, experience} = require('../contracts/fixtures/draft-review.json');
  const handlers = new Map();
  registerWriting((name, handler) => handlers.set(name, handler), {request:(method, params) => ({method, params})});
  for (const [method, params] of [['drafts.review', review], ['drafts.confirmExperience', experience]]) {
    const send = handlers.get(method);
    assert.deepEqual(send(params), {method, params});
    for (const key of Object.keys(params)) {
      const partial = {...params};
      delete partial[key];
      assert.throws(() => send(partial), /INVALID_PARAMS/);
    }
    for (const override of [{id:''}, {expectedRevision:0}, {expectedRevision:true}, {expectedRevision:1.1},
      {blocked:false}, {status:'confirmed'}, {source:'note'}, {quote:'주장'}, {blockIds:['b']}, {severity:'INFO'}]) {
      assert.throws(() => send({...params, ...override}), /INVALID_PARAMS/);
    }
  }
  const confirm = handlers.get('drafts.confirmExperience');
  assert.equal(confirm({...experience, confirmed:false}).params.confirmed, false);
  for (const override of [{confirmed:'true'}, {confirmed:1}, {confirmed:null}, {claimId:''}, {claimId:'가'.repeat(65)}]) {
    assert.throws(() => confirm({...experience, ...override}), /INVALID_PARAMS/);
  }
});

test('경험 확인은 두 엔진에 공유되며 이전 창의 확인으로 수정된 글이 통과되지 않는다', async t => {
  const {execFileSync} = require('node:child_process');
  const {registerWriting} = require('../desktop/main/writing-ipc.cjs');
  const {article, experience} = require('../contracts/fixtures/draft-review.json');
  const dir = mkdtempSync(path.join(tmpdir(), 'devlog-review-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const db = path.join(dir, 'review.sqlite3');
  const id = execFileSync('python3', ['-c', [
    'import json, sqlite3, sys, drafts, main, writing',
    'db = sqlite3.connect(sys.argv[1])',
    'main.initialize_database(db)',
    'article = json.load(sys.stdin)',
    'with db:',
    '    snapshot = writing.snapshot_request(db, "legacy", 0, 0)',
    '    print(drafts.create(db, "legacy", snapshot["snapshotId"], "fixture", "offline",',
    '                        article["claims"][0]["text"], generation=article))',
  ].join('\n'), db], {cwd:path.join(__dirname, '../engine'), input:JSON.stringify(article), encoding:'utf8'}).trim();
  function client() {
    const engine = new Engine('python3', ['engine/main.py', '--db', db]);
    t.after(() => engine.stop());
    const handlers = new Map();
    registerWriting((method, handler) => handlers.set(method, handler), engine);
    return (name, params = {}) => handlers.get('drafts.' + name)({...params, id});
  }
  const one = client();
  const two = client();
  const initial = await one('get');
  const pending = await one('review', {expectedRevision:1});
  assert.equal(pending.blocked, true);
  assert.equal(pending.claims[0].status, 'needs_confirmation');
  assert.deepEqual(pending.claims[0].blockIds, [initial.blocks[0].id]);
  const first = await two('confirmExperience', experience);
  assert.equal(first.blocked, false);
  assert.equal(first.claims[0].status, 'confirmed');
  assert.deepEqual(await one('review', {expectedRevision:1}), first);
  assert.deepEqual(await one('get'), initial);
  assert.deepEqual(await one('confirmExperience', {...experience, confirmed:false}), pending);
  await two('confirmExperience', experience);
  await one('save', {expectedRevision:1, markdown:initial.markdown + '\n\n새로 추가한 내용이다.'});
  await assert.rejects(two('confirmExperience', experience), /CONFLICT/);
  await assert.rejects(two('review', {expectedRevision:1}), /CONFLICT/);
  const updated = await two('review', {expectedRevision:2});
  assert.equal(updated.blocked, true);
  assert.ok(updated.issues.includes('body_changed'));
  assert.equal(updated.claims[0].status, 'needs_confirmation');
  assert.deepEqual((await two('get')).generation, article);
  assert.equal((await one('versions')).length, 2);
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
