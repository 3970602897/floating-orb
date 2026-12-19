const { app, BrowserWindow, ipcMain, screen, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// ==================== 单实例锁：保证只有一个进程 ====================
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // 已经有实例在运行，当前进程直接退出
  app.quit();
} else {
  app.on('second-instance', () => {
    // 用户再次双击 exe：销毁所有旧窗口，重新创建一个新悬浮球
    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) w.destroy();
    });
    win = null;
    penMode = false;
    createWindow();
  });
}

let win;
let penMode = false;

const getStudentsFile = () => path.join(app.getPath('userData'), 'students.json');
const getConfigFile = () => path.join(app.getPath('userData'), 'config.json');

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
    width,
    height,
    x: 0,
    y: 0,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 允许摄像头权限
  win.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'media');
  });
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media';
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    win.showInactive();
    win.setIgnoreMouseEvents(true, { forward: true });
  });

  win.on('closed', () => {
    win = null;
  });
}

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

/* ==================== 学生数据读写 ==================== */
function readStudents() {
  try {
    const file = getStudentsFile();
    if (!fs.existsSync(file)) return [];
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

function writeStudents(list) {
  const file = getStudentsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
}

ipcMain.handle('load-students', () => readStudents());
ipcMain.handle('save-students', (_e, list) => {
  writeStudents(list);
  return true;
});

ipcMain.handle('add-score', (_e, { id, delta }) => {
  const list = readStudents();
  const stu = list.find((s) => String(s.id) === String(id));
  if (stu) {
    const d = Number(delta) || 0;
    stu.todayScore = Number(stu.todayScore || 0) + d;
    stu.totalScore = Number(stu.totalScore || 0) + d;
    writeStudents(list);
  }
  return list;
});

/* ==================== 展台摄像头配置 ==================== */
function readConfig() {
  try {
    const file = getConfigFile();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(cfg) {
  const file = getConfigFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}

ipcMain.handle('get-document-camera', () => {
  const cfg = readConfig();
  return cfg.documentCameraPath || '';
});

ipcMain.handle('choose-document-camera', async () => {
  const result = await dialog.showOpenDialog(win || undefined, {
    title: '选择展台摄像头程序 (.exe)',
    properties: ['openFile'],
    filters: [{ name: '可执行文件', extensions: ['exe'] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const exePath = result.filePaths[0];
  const cfg = readConfig();
  cfg.documentCameraPath = exePath;
  writeConfig(cfg);
  return exePath;
});

ipcMain.handle('clear-document-camera', () => {
  const cfg = readConfig();
  delete cfg.documentCameraPath;
  writeConfig(cfg);
  return true;
});

ipcMain.handle('launch-document-camera', async () => {
  const cfg = readConfig();
  const exePath = cfg.documentCameraPath;
  if (!exePath) return { ok: false, needChoose: true };
  if (!fs.existsSync(exePath)) {
    return { ok: false, needChoose: true, error: '程序路径不存在' };
  }
  try {
    const child = spawn(exePath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, path: exePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

/* ==================== 每周四 24:00 清零 ==================== */
function settleWeekly() {
  const list = readStudents();
  list.forEach((s) => {
    s.todayScore = 0;
  });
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

if (gotTheLock) {
  app.whenReady().then(() => {
    setupAutoLaunch();
    createWindow();
    scheduleWeeklySettlement();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    // 销毁旧窗口准备重建时，不退出应用
  });
}