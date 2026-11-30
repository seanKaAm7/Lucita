const {test} = require('node:test');
const assert = require('node:assert/strict');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {Engine} = require('../desktop/main/engine.cjs');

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
