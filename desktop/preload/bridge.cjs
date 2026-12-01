const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('devlog', {
  listNotes: () => ipcRenderer.invoke('library.list', {}),
  createNote: () => ipcRenderer.invoke('library.create', {}),
  readNote: (params) => ipcRenderer.invoke('library.get', params),
  writeNote: (params) => ipcRenderer.invoke('library.save', params),
  listVersions: (params) => ipcRenderer.invoke('library.versions', params),
  readVersion: (params) => ipcRenderer.invoke('library.version', params),
  previewNote: (params) => ipcRenderer.invoke('library.preview', params),
  listPresets: () => ipcRenderer.invoke('presets.list', {}),
  createPreset: (params) => ipcRenderer.invoke('presets.create', params),
  editPreset: (params) => ipcRenderer.invoke('presets.edit', params),
  archivePreset: (params) => ipcRenderer.invoke('presets.archive', params),
  defaultPreset: (params) => ipcRenderer.invoke('presets.default', params),
  getRequest: (params) => ipcRenderer.invoke('requests.get', params),
  saveRequest: (params) => ipcRenderer.invoke('requests.save', params),
  snapshotRequest: (params) => ipcRenderer.invoke('requests.snapshot', params),
  getNote: () => ipcRenderer.invoke('notes.get'),
  saveNote: (text, expectedRevision) => ipcRenderer.invoke('notes.save', text, expectedRevision),
  preview: revision => ipcRenderer.invoke('drafts.preview', revision),
  getTheme: () => ipcRenderer.invoke('theme.get'),
  setTheme: mode => ipcRenderer.invoke('theme.set', mode),
});
