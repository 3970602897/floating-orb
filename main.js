const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');

let win;
let penMode = false;

const DATA_FILE = path.join(__dirname, 'data', 'students.json');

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
    win.setIgnoreMouseEvents(true, { forward: true });
  });
}

// 修复：区分 true/false 的参数传递，避免穿透状态异常
ipcMain.on('set-ignore-mouse-events', (_event, ignore, options) => {
  if (!win || win.isDestroyed()) return;
  if (ignore) {
    win.setIgnoreMouseEvents(true, options || { forward: true });
  } else {
    win.setIgnoreMouseEvents(false);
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
  if (enabled) {
    win.setIgnoreMouseEvents(false);
  } else {
    win.setIgnoreMouseEvents(true, { forward: true });
  }
});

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

// 每周四 24:00（周五 00:00）清零
function settleWeekly() {
  const list = readStudents();
  list.forEach((s) => { s.todayScore = 0; });
  writeStudents(list);
}

function getNextThursdayMidnight() {
  const now = new Date();
  const next = new Date(now);
  let daysUntilFriday = (5 - now.getDay() + 7) % 7;
  if (daysUntilFriday === 0) daysUntilFriday = 7;
  next.setDate(now.getDate() + daysUntilFriday);
  next.setHours(0, 0, 0, 0);
  return next;
}

function scheduleWeeklySettlement() {
  const now = new Date();
  const next = getNextThursdayMidnight();
  const delay = Math.max(1000, next.getTime() - now.getTime());

  setTimeout(() => {
    settleWeekly();
    if (win && !win.isDestroyed()) win.webContents.send('daily-settled');
    scheduleWeeklySettlement();
  }, delay);
}

app.whenReady().then(() => {
  setupAutoLaunch();
  createWindow();
  scheduleWeeklySettlement();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {});