const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbAPI', {
  setIgnoreMouseEvents: (ignore, options) => ipcRenderer.send('set-ignore-mouse-events', ignore, options),
  dragWindow: (dx, dy) => ipcRenderer.send('window-drag', { dx, dy }),
  setPenMode: (enabled) => ipcRenderer.send('set-pen-mode', enabled),
  loadStudents: () => ipcRenderer.invoke('load-students'),
  saveStudents: (list) => ipcRenderer.invoke('save-students', list),
  addScore: (payload) => ipcRenderer.invoke('add-score', payload),
  onDailySettled: (cb) => ipcRenderer.on('daily-settled', cb),
});