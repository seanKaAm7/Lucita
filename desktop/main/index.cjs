const { app, BrowserWindow, ipcMain, nativeTheme, systemPreferences, session, Menu, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { Engine } = require('./engine.cjs');

const entry = path.join(__dirname, '../renderer-dist/index.html');
const modes = new Set(['system', 'light', 'dark']);
let engine;
let stopAI;
let window;
function openEditor() {
  window = new BrowserWindow({ width: 1080, height: 800, minWidth: 540, minHeight: 500,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202020' : '#faf9f6',
    webPreferences: { preload: path.join(__dirname, '../preload/bridge.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', title: '저장 확인', message: '아직 저장되지 않은 내용이 있습니다.',
      buttons: ['편집 계속', '저장하지 않고 닫기'], defaultId: 0, cancelId: 0
    });
    if (choice === 1) event.preventDefault();
  });
  window.on('closed', () => { window = undefined; });
  window.loadFile(entry);
}
function register(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!window || event.sender !== window.webContents || !event.senderFrame ||
        event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== pathToFileURL(entry).href)
      throw new Error('INVALID_SENDER');
    return handler(...args);
  });
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_PARAMS');
  return value;
}
function initialize() {
  const profile = app.getPath('userData');
  fs.mkdirSync(profile, {recursive:true});
  const appearanceStore = require('./appearance-store.cjs').createAppearanceStore(profile);
  register('appearance.get', () => appearanceStore.get());
  register('appearance.save', params => appearanceStore.save(params));
  const themeFile = path.join(profile, 'appearance.json');
  try {
    const mode = JSON.parse(fs.readFileSync(themeFile, 'utf8')).mode;
    if (modes.has(mode)) nativeTheme.themeSource = mode;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('저장된 외관을 읽지 못해 시스템 설정을 사용합니다.');
  }
  const db = path.join(profile, 'devlog.sqlite3');
  const localPython = path.join(app.getAppPath(), '.venv-build/bin/python');
  const createEngine = () => app.isPackaged
    ? new Engine(path.join(process.resourcesPath, 'engine/devlog-engine'), ['--db', db])
    : new Engine(fs.existsSync(localPython) ? localPython : 'python3', [path.join(app.getAppPath(), 'engine/main.py'), '--db', db]);
  engine = createEngine();
  stopAI = require('./ai-ipc.cjs').registerAI(register, createEngine);
  require('./writing-ipc.cjs').registerWriting(register, engine);
  require('./attachment-ipc.cjs').registerAttachments(register, engine, () =>
    dialog.showOpenDialog(window, {title:'첨부 파일 선택', properties:['openFile']}));
  register('notes.get', () => engine.request('notes.get'));
  register('notes.save', (text, expectedRevision) => {
    if (typeof text !== 'string' || text.length > 200000 || [...text].length > 100000) throw new Error('INVALID_PARAMS');
    return engine.request('notes.save', { text, expectedRevision: revision(expectedRevision) });
  });
  register('drafts.preview', value => engine.request('drafts.preview', {revision: revision(value)}));
  register('theme.systemAppearance', () =>
    systemPreferences.getUserDefault('AppleInterfaceStyle', 'string') === 'Dark' ? 'dark' : 'light');
  register('theme.get', () => nativeTheme.themeSource);
  register('theme.set', mode => {
    if (!modes.has(mode)) throw new Error('INVALID_PARAMS');
    fs.writeFileSync(themeFile + '.tmp', JSON.stringify({mode}), {mode:0o600});
    fs.renameSync(themeFile + '.tmp', themeFile);
    nativeTheme.themeSource = mode;
    return mode;
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // 앱 메뉴에는 편집기의 텍스트 조작과 기본 창 제어만 제공한다.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {role:'appMenu'}, {role:'editMenu'}, {role:'windowMenu'}
  ]));
  openEditor();
  app.on('activate', () => { if (!window) openEditor(); });
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  app.whenReady().then(initialize);
} else {
  app.quit();
}
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { stopAI?.(); engine?.stop(); });
