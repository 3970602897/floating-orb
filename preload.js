const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbAPI', {
  setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send('set-ignore-mouse-events', ignore, options),
  dragWindow: (dx, dy) => ipcRenderer.send('window-drag', { dx, dy }),
  setPenMode: (enabled) => ipcRenderer.send('set-pen-mode', enabled),

  loadStudents: () => ipcRenderer.invoke('load-students'),
  saveStudents: (list) => ipcRenderer.invoke('save-students', list),
  addScore: (payload) => ipcRenderer.invoke('add-score', payload),

  getDocumentCamera: () => ipcRenderer.invoke('get-document-camera'),
  chooseDocumentCamera: () => ipcRenderer.invoke('choose-document-camera'),
  clearDocumentCamera: () => ipcRenderer.invoke('clear-document-camera'),
  launchDocumentCamera: () => ipcRenderer.invoke('launch-document-camera'),

  aiVisionPick: (payload) => ipcRenderer.invoke('ai-vision-pick', payload),

  onDailySettled: (cb) => ipcRenderer.on('daily-settled', cb),
});