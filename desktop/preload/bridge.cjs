const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('devlog', {
  getNote: () => ipcRenderer.invoke('notes.get'),
  saveNote: (text, expectedRevision) => ipcRenderer.invoke('notes.save', text, expectedRevision),
  preview: revision => ipcRenderer.invoke('drafts.preview', revision),
  getTheme: () => ipcRenderer.invoke('theme.get'),
  setTheme: mode => ipcRenderer.invoke('theme.set', mode),
});
