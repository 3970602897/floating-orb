const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');

let win;
let penMode = false;

const DATA_FILE = path.join(__dirname, 'data', 'students.json');

// 开机自启设置
function setupAutoLaunch() {
  const exeName = path.basename(process.execPath);
  app.setLoginItemSettings({
    openAtLogin: true,
    path: process.execPath,
    args: ['--processStart', `"${exeName}"`, '--process-start-args', '--hidden'],
  });
}

function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;

  win = new BrowserWindow({
    width, height, x: 0, y: 0,
    frame: false, transparent: true, alwaysOnTop: true,
    skipTaskbar: true, resizable: false, hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    win.showInactive();
    win.setIgnoreMouseEvents(true, { forward: true }); // 默认全局穿透
  });
}

// 接收渲染层的穿透指令
ipcMain.on('set-ignore-mouse-events', (_event, ignore, options) => {
  if (win && !win.isDestroyed()) {
    win.setIgnoreMouseEvents(ignore, options || { forward: true });
  }
});

ipcMain.on('window-drag', (_event, { dx, dy }) => {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  win.setPosition(x + dx, y + dy);
});

ipcMain.on('set-pen-mode', (_event, enabled) => {
  penMode = enabled;
  if (!win || win.isDestroyed()) return;
  win.setIgnoreMouseEvents(!enabled, enabled ? {} : { forward: true });
});

// 数据读写
function readStudents() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return []; }
}
function writeStudents(list) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 2), 'utf8');
}

ipcMain.handle('load-students', () => readStudents());
ipcMain.handle('save-students', (_e, list) => { writeStudents(list); return true; });
ipcMain.handle('add-score', (_e, { id, delta }) => {
  const list = readStudents();
  const stu = list.find((s) => s.id === id);
  if (stu) {
    stu.todayScore = (stu.todayScore || 0) + delta;
    stu.totalScore = (stu.totalScore || 0) + delta;
    writeStudents(list);
  }
  return list;
});

// 每日自动清算
function settleDaily() {
  const list = readStudents();
  list.forEach((s) => { s.todayScore = 0; });
  writeStudents(list);
}
function scheduleDailySettlement() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0);
  const delay = next.getTime() - now.getTime();
  setTimeout(() => {
    settleDaily();
    if (win && !win.isDestroyed()) win.webContents.send('daily-settled');
    scheduleDailySettlement();
  }, delay);
}

app.whenReady().then(() => {
  setupAutoLaunch();
  createWindow();
  scheduleDailySettlement();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {});