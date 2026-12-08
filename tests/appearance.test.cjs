const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {EDITORIAL, resolvePalette, themeIssues} = require('../desktop/shared/appearance.mjs');
const {createAppearanceStore} = require('../desktop/main/appearance-store.cjs');

function workspace(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-theme-'));
  t.after(() => fs.rmSync(profile, {recursive: true, force: true}));
  return {
    profile,
    file: path.join(profile, 'themes.json'),
    store: createAppearanceStore(profile),
  };
}

function userTheme(id = 'sample') {
  return {...structuredClone(EDITORIAL), id, name: '기록 테마'};
}

test('테마를 선택, 복제, 수정, 삭제하고 재실행 시 복원한다', (t) => {
  const {profile, file, store} = workspace(t);
  const brightness = path.join(profile, 'appearance.json');
  fs.writeFileSync(brightness, '{"mode":"dark"}');
  assert.deepEqual(store.get(), {version: 1, revision: 0, activeId: 'editorial', themes: [], recovered: false});

  const personal = userTheme();
  personal.light.accent = '#483957';
  personal.editor = {font: 'serif', size: 18, lineHeight: 1.9, width: 840, density: 'compact'};
  const initial = store.save({expectedRevision: 0, activeId: personal.id, themes: [personal]});
  assert.deepEqual(initial.themes, [personal]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const reopened = createAppearanceStore(profile);
  assert.deepEqual(reopened.get(), initial);

  const copy = {...structuredClone(personal), id: 'copy', name: ' 복제 테마 '};
  copy.dark.accent = '#e3c1ad';
  const updated = reopened.save({expectedRevision: initial.revision, activeId: copy.id, themes: [personal, copy]});
  assert.deepEqual(updated.themes[0], personal);
  assert.deepEqual(updated.themes[1], {...copy, name: '복제 테마'});
  const removed = store.save({expectedRevision: updated.revision, activeId: 'editorial', themes: [personal]});
  assert.deepEqual(reopened.get(), removed);
  assert.equal(removed.activeId, 'editorial');
  assert.deepEqual(removed.themes, [personal]);
  assert.equal(fs.readFileSync(brightness, 'utf8'), '{"mode":"dark"}');
});

test('잘못된 입력과 오래된 revision은 저장된 테마를 변경하지 않는다', (t) => {
  const {profile, store} = workspace(t);
  assert.deepEqual(themeIssues(EDITORIAL), []);
  const valid = userTheme();
  const payload = {expectedRevision: 0, activeId: valid.id, themes: [valid]};
  const current = store.save(payload);

  assert.throws(() => createAppearanceStore(profile).save(payload), /CONFLICT/);
  const invalidColor = structuredClone(valid);
  invalidColor.light.accent = 'url(https://theme-fixture.invalid)';
  const lowContrast = structuredClone(valid);
  lowContrast.dark.ink = lowContrast.dark.paper;
  const invalidEditor = structuredClone(valid);
  invalidEditor.editor.lineHeight = 1.35;
  const editorWithBigInt = structuredClone(valid);
  editorWithBigInt.editor.size = 16n;
  const extra = {...valid, customCSS: 'color:red'};
  for (const themes of [[EDITORIAL], [valid, valid], [invalidColor], [lowContrast], [invalidEditor],
    [editorWithBigInt], [extra]]) {
    assert.throws(() => store.save({...payload, expectedRevision: current.revision, themes}), /INVALID_PARAMS/);
  }
  assert.throws(() => store.save({...payload, expectedRevision: current.revision, activeId: 'missing'}), /INVALID_PARAMS/);
  assert.throws(() => store.save({...payload, expectedRevision: '1'}), /INVALID_PARAMS/);
  assert.deepEqual(store.get(), current);
  assert.match(themeIssues(lowContrast).join('\n'), /다크.*4\.5:1/);
  assert.equal(resolvePalette(invalidColor.light)['--accent'], EDITORIAL.light.accent);
});

test('손상 파일을 표시하고 새 테마 적용 시 복구한다', (t) => {
  const {file, store} = workspace(t);
  for (const broken of ['{', '{ "version": 2 }', Buffer.from([0xc0, 0xae]), Buffer.alloc(150_000)]) {
    fs.writeFileSync(file, broken);
    assert.deepEqual(store.get(), {version: 1, revision: 0, activeId: 'editorial', themes: [], recovered: true});
    assert.deepEqual(fs.readFileSync(file), Buffer.from(broken));
  }
  const valid = userTheme();
  const saved = store.save({expectedRevision: 0, activeId: valid.id, themes: [valid]});
  assert.equal(saved.recovered, false);
  assert.deepEqual(store.get(), saved);
});

test('설정 파일의 심볼릭 링크를 따라가지 않는다', (t) => {
  const {file, profile, store} = workspace(t);
  const target = path.join(profile, 'fixture.json');
  fs.writeFileSync(target, '합성 자료');
  fs.symlinkSync(target, file);
  assert.equal(store.get().recovered, true);
  store.save({expectedRevision: 0, activeId: 'editorial', themes: []});
  assert.equal(fs.readFileSync(target, 'utf8'), '합성 자료');
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
});

test('파일 읽기·교체 오류를 보고하고 이전 저장을 보존한다', (t) => {
  const {file, profile, store} = workspace(t);
  const initial = store.save({expectedRevision: 0, activeId: 'editorial', themes: []});
  const valid = userTheme();
  const denied = (method) => Object.assign(new Error(method), {code: 'EACCES'});
  const realOpen = fs.openSync;
  const failingOpen = t.mock.method(fs, 'openSync', (target, ...args) => {
    if (target === file) throw denied('open');
    return realOpen(target, ...args);
  });
  assert.throws(() => store.get(), /APPEARANCE_STORAGE_ERROR/);
  failingOpen.mock.restore();

  const failingRename = t.mock.method(fs, 'renameSync', () => { throw denied('rename'); });
  assert.throws(() => store.save({expectedRevision: 1, activeId: valid.id, themes: [valid]}), /APPEARANCE_STORAGE_ERROR/);
  failingRename.mock.restore();
  assert.deepEqual(store.get(), initial);
  assert.deepEqual(fs.readdirSync(profile), ['themes.json']);
});
