const { app, BrowserWindow, ipcMain, screen, dialog, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

let win = null;
let penMode = false;
let createTimer = null;

// ==================== 单实例锁 ====================
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (createTimer) {
      clearTimeout(createTimer);
      createTimer = null;
    }
    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) w.destroy();
    });
    win = null;
    penMode = false;
    if (app.isReady()) createWindow();
  });
}

const isAutoStartLaunch = process.argv.includes('--hidden');

const getStudentsFile = () => path.join(app.getPath('userData'), 'students.json');
const getConfigFile = () => path.join(app.getPath('userData'), 'config.json');
const getHistoryFile = () => path.join(app.getPath('userData'), 'history.json');

// ==================== 安全开机自启 ====================
function isTempPortablePath(exePath) {
  if (!exePath) return true;
  const p = String(exePath).toLowerCase();
  return (
    p.includes('\\appdata\\local\\temp\\') ||
    p.includes('\\windows\\temp\\') ||
    p.includes('\\temp\\')
  );
}

function resolveStableExePath() {
  try {
    const portableFile = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableFile && fs.existsSync(portableFile) && !isTempPortablePath(portableFile)) {
      return portableFile;
    }
  } catch {}

  try {
    if (process.execPath && fs.existsSync(process.execPath) && !isTempPortablePath(process.execPath)) {
      return process.execPath;
    }
  } catch {}

  return '';
}

function cleanupInvalidAutoLaunch() {
  try {
    const current = app.getLoginItemSettings();
    if (!current.openAtLogin) return;
    const oldPath = current.path || '';
    if (!oldPath || isTempPortablePath(oldPath) || !fs.existsSync(oldPath)) {
      app.setLoginItemSettings({
        openAtLogin: false,
        name: 'FloatingOrb',
      });
    }
  } catch (err) {
    console.error('[AutoLaunch] cleanup error:', err);
  }
}

function setupAutoLaunch() {
  try {
    cleanupInvalidAutoLaunch();
    const stableExe = resolveStableExePath();
    if (!stableExe) {
      console.log('[AutoLaunch] 临时路径运行，跳过开机自启注册');
      return;
    }
    app.setLoginItemSettings({
      openAtLogin: true,
      name: 'FloatingOrb',
      path: stableExe,
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('[AutoLaunch] setup error:', err);
  }
}

// ==================== 窗口创建 ====================
function getSafeWorkArea() {
  try {
    const display = screen.getPrimaryDisplay();
    if (display && display.workAreaSize && display.workAreaSize.width > 0) {
      return display.workAreaSize;
    }
  } catch {}
  return { width: 1280, height: 720 };
}

function forcePassThrough(delayMs = 0) {
  const run = () => {
    if (!win || win.isDestroyed() || penMode) return;
    try {
      win.setIgnoreMouseEvents(true, { forward: true });
    } catch (err) {
      console.error('setIgnoreMouseEvents error:', err);
    }
  };
  if (delayMs > 0) setTimeout(run, delayMs);
  else run();
}

function createWindow() {
  try {
    const { width, height } = getSafeWorkArea();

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

    const ses = win.webContents.session;
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === 'media') return callback(true);
      callback(false);
    });
    ses.setPermissionCheckHandler((_wc, permission) => {
      return permission === 'media';
    });

    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      penMode = false;
      forcePassThrough(0);
      win.showInactive();
      forcePassThrough(600);
      forcePassThrough(2000);
    });

    win.on('closed', () => { win = null; });

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error('Renderer load failed:', code, desc);
      forcePassThrough(0);
    });
  } catch (err) {
    console.error('createWindow error:', err);
  }
}

function scheduleCreateWindow() {
  if (isAutoStartLaunch) {
    createTimer = setTimeout(() => {
      createTimer = null;
      createWindow();
    }, 4000);
  } else {
    createWindow();
  }
}

function registerSafetyShortcuts() {
  try {
    globalShortcut.register('CommandOrControl+Alt+Shift+Q', () => app.quit());
    globalShortcut.register('CommandOrControl+Alt+Shift+P', () => {
      if (!win || win.isDestroyed()) return;
      penMode = !penMode;
      try {
        if (penMode) win.setIgnoreMouseEvents(false);
        else win.setIgnoreMouseEvents(true, { forward: true });
      } catch {}
    });
  } catch {}
}

// ==================== IPC 窗口控制 ====================
ipcMain.on('set-ignore-mouse-events', (_event, ignore, options) => {
  if (!win || win.isDestroyed()) return;
  if (ignore) win.setIgnoreMouseEvents(true, options || { forward: true });
  else win.setIgnoreMouseEvents(false);
});

ipcMain.on('window-drag', (_event, { dx, dy }) => {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  win.setPosition(x + dx, y + dy);
});

ipcMain.on('set-pen-mode', (_event, enabled) => {
  penMode = Boolean(enabled);
  if (!win || win.isDestroyed()) return;
  if (penMode) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
});

// ==================== 配置、学生、历史 ====================
function readConfig() {
  try {
    const file = getConfigFile();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return {}; }
}

function writeConfig(cfg) {
  const file = getConfigFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}

function readStudents() {
  try {
    const file = getStudentsFile();
    if (!fs.existsSync(file)) return [];
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return []; }
}

function writeStudents(list) {
  const file = getStudentsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
}

function readHistory() {
  try {
    const file = getHistoryFile();
    if (!fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

function writeHistory(list) {
  const file = getHistoryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf8');
}

ipcMain.handle('load-students', () => readStudents());
ipcMain.handle('save-students', (_e, list) => { writeStudents(list); return true; });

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

ipcMain.handle('load-history', () => readHistory());

ipcMain.handle('clear-history', () => {
  writeHistory([]);
  return [];
});

// ==================== 展台摄像头 ====================
ipcMain.handle('get-document-camera', () => readConfig().documentCameraPath || '');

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
  if (!fs.existsSync(exePath)) return { ok: false, needChoose: true, error: '路径不存在' };
  try {
    const child = spawn(exePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { ok: true, path: exePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// ==================== 白板程序 ====================
ipcMain.handle('get-whiteboard-app', () => readConfig().whiteboardPath || '');

ipcMain.handle('choose-whiteboard-app', async () => {
  const result = await dialog.showOpenDialog(win || undefined, {
    title: '选择白板程序 (.exe 或 .lnk)',
    properties: ['openFile'],
    filters: [
      { name: '白板程序或快捷方式', extensions: ['exe', 'lnk'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const exePath = result.filePaths[0];
  const cfg = readConfig();
  cfg.whiteboardPath = exePath;
  writeConfig(cfg);
  return exePath;
});

ipcMain.handle('clear-whiteboard-app', () => {
  const cfg = readConfig();
  delete cfg.whiteboardPath;
  writeConfig(cfg);
  return true;
});

ipcMain.handle('launch-whiteboard-app', async () => {
  const cfg = readConfig();
  const targetPath = cfg.whiteboardPath;
  if (!targetPath) return { ok: false, needChoose: true };
  if (!fs.existsSync(targetPath)) return { ok: false, needChoose: true, error: '白板路径不存在' };
  try {
    if (targetPath.toLowerCase().endsWith('.lnk')) {
      const child = spawn('cmd.exe', ['/c', 'start', '', targetPath], {
        detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.unref();
    } else {
      const child = spawn(targetPath, [], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
    }
    return { ok: true, path: targetPath };
  } catch (err) {
    try {
      await shell.openPath(targetPath);
      return { ok: true, path: targetPath };
    } catch (e2) {
      return { ok: false, error: String(err || e2) };
    }
  }
});

// ==================== 自动点击“体验白板” ====================
ipcMain.handle('auto-click-whiteboard-enter', async () => {
  return new Promise((resolve) => {
    const psScript = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MouseClick {
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
    public static void LeftClick(int x, int y) {
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(50);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(50);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }
}
"@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$el = $null
try {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "体验白板")
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
} catch {}
if ($null -eq $el) {
    try {
        $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($w in $wins) {
            try {
                $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                foreach ($item in $all) {
                    $n = $item.Current.Name
                    if ($n -and $n.Contains("体验白板")) { $el = $item; break }
                }
            } catch {}
            if ($null -ne $el) { break }
        }
    } catch {}
}
if ($null -ne $el) {
    $pattern = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
        Write-Output "INVOKED"
    } else {
        $rect = $el.Current.BoundingRectangle
        if ($rect.Width -gt 0 -and $rect.Height -gt 0) {
            $cx = [int]($rect.Left + $rect.Width / 2)
            $cy = [int]($rect.Top + $rect.Height / 2)
            [MouseClick]::LeftClick($cx, $cy)
            Write-Output "CLICKED"
        } else { Write-Output "NO_RECT" }
    }
} else { Write-Output "NOT_FOUND" }
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve({ ok: false, clicked: false, error: String(err) });
        const out = String(stdout || '').trim();
        resolve({ ok: true, clicked: out.includes('INVOKED') || out.includes('CLICKED'), raw: out });
      }
    );
  });
});

// ==================== AI 选人代理 ====================
ipcMain.handle('ai-vision-pick', async (_e, payload) => {
  try {
    const { endpoint, apiKey, model, imageBase64 } = payload || {};
    if (!endpoint || !apiKey) return { ok: false, error: '未配置 AI 接口' };
    const prompt = [
      '你是课堂摄像头选人助手。请观察图片中的人脸，找出画面里所有清晰可见的人，',
      '随机挑选其中一个人。返回严格 JSON，不要 markdown 代码块：',
      '{"count": 人数, "pickedIndex": 选中的序号(从1开始), "box": {"x": 0-1, "y": 0-1, "w": 0-1, "h": 0-1}, "desc": "简短描述"}',
      '其中 box 为归一化坐标。'
    ].join('');
    const body = {
      model: model || 'gpt-4o-mini',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: imageBase64 } },
        ],
      }],
      temperature: 0.7,
      max_tokens: 300,
    };
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    const text = await resp.text();
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 300)}` };
    const data = JSON.parse(text);
    const content = data?.choices?.[0]?.message?.content || data?.output?.text || data?.result || '';
    let parsed = null;
    if (typeof content === 'string') {
      const m = content.match(/\{[\s\S]*\}/);
      if (m) try { parsed = JSON.parse(m[0]); } catch {}
    } else if (typeof content === 'object') parsed = content;
    if (!parsed) return { ok: false, error: 'AI 返回内容无法解析为 JSON' };
    return { ok: true, data: parsed };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// ==================== 每周四 24:00 清算 + 历史归档 ====================
function formatDateTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getMostRecentThursdayMidnight(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const day = d.getDay(); // 周五=5，周四24点即周五0点
  let diff = (day - 5 + 7) % 7;
  d.setDate(d.getDate() - diff);
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 7);
  return d.getTime();
}

function archiveAndResetWeekly() {
  const list = readStudents();
  if (list.length) {
    const history = readHistory();
    const snapshot = {
      time: Date.now(),
      label: formatDateTime(Date.now()) + ' 周清算',
      students: list.map((s) => ({
        id: String(s.id || ''),
        name: String(s.name || ''),
        todayScore: Number(s.todayScore || 0),
        totalScore: Number(s.totalScore || 0),
      })),
    };
    history.unshift(snapshot);
    if (history.length > 50) history.length = 50;
    writeHistory(history);
  }

  list.forEach((s) => { s.todayScore = 0; });
  writeStudents(list);

  const cfg = readConfig();
  cfg.lastWeeklyReset = Date.now();
  writeConfig(cfg);
}

function checkMissedWeeklyReset() {
  try {
    const cfg = readConfig();
    const last = Number(cfg.lastWeeklyReset || 0);
    const recentTarget = getMostRecentThursdayMidnight();
    if (recentTarget > last) {
      const list = readStudents();
      const hasNonZero = list.some((s) => Number(s.todayScore || 0) !== 0);
      if (last > 0 || hasNonZero) {
        archiveAndResetWeekly();
      } else {
        cfg.lastWeeklyReset = recentTarget;
        writeConfig(cfg);
      }
    }
  } catch (err) {
    console.error('checkMissedWeeklyReset error:', err);
  }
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
  const now = Date.now();
  const next = getNextThursdayMidnight().getTime();
  const delay = Math.max(1000, next - now);

  setTimeout(() => {
    archiveAndResetWeekly();
    if (win && !win.isDestroyed()) win.webContents.send('daily-settled');
    scheduleWeeklySettlement();
  }, delay);
}

// ==================== 生命周期 ====================
if (gotTheLock) {
  app.whenReady().then(() => {
    try { setupAutoLaunch(); } catch (e) { console.error(e); }
    checkMissedWeeklyReset();
    registerSafetyShortcuts();
    scheduleCreateWindow();
    scheduleWeeklySettlement();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        if (createTimer) {
          clearTimeout(createTimer);
          createTimer = null;
        }
        createWindow();
      }
    });
  });

  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch {}
  });

  app.on('window-all-closed', () => {});
}const { app, BrowserWindow, ipcMain, screen, dialog, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

// ==================== 全局状态 ====================
let win = null;
let penMode = false;
let createTimer = null;

// ==================== 单实例锁 ====================
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 如果还在开机延迟阶段，直接取消延迟
    if (createTimer) {
      clearTimeout(createTimer);
      createTimer = null;
    }

    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) w.destroy();
    });
    win = null;
    penMode = false;

    if (app.isReady()) {
      createWindow();
    }
  });
}

const isAutoStartLaunch = process.argv.includes('--hidden');

const getStudentsFile = () => path.join(app.getPath('userData'), 'students.json');
const getConfigFile = () => path.join(app.getPath('userData'), 'config.json');

// ==================== 开机自启（安全修复版） ====================
function isTempPortablePath(exePath) {
  if (!exePath) return true;
  const p = String(exePath).toLowerCase();
  return (
    p.includes('\\appdata\\local\\temp\\') ||
    p.includes('\\windows\\temp\\') ||
    p.includes('\\temp\\')
  );
}

function resolveStableExePath() {
  try {
    const portableFile = process.env.PORTABLE_EXECUTABLE_FILE;
    if (portableFile && fs.existsSync(portableFile) && !isTempPortablePath(portableFile)) {
      return portableFile;
    }
  } catch {}

  try {
    if (process.execPath && fs.existsSync(process.execPath) && !isTempPortablePath(process.execPath)) {
      return process.execPath;
    }
  } catch {}

  return '';
}

function cleanupInvalidAutoLaunch() {
  try {
    const current = app.getLoginItemSettings();
    if (!current.openAtLogin) return;

    const oldPath = current.path || '';
    if (!oldPath || isTempPortablePath(oldPath) || !fs.existsSync(oldPath)) {
      app.setLoginItemSettings({
        openAtLogin: false,
        name: 'FloatingOrb',
      });
    }
  } catch (err) {
    console.error('[AutoLaunch] cleanup error:', err);
  }
}

function setupAutoLaunch() {
  try {
    cleanupInvalidAutoLaunch();

    const stableExe = resolveStableExePath();
    if (!stableExe) {
      console.log('[AutoLaunch] 当前运行路径为临时路径，跳过开机自启注册');
      return;
    }

    app.setLoginItemSettings({
      openAtLogin: true,
      name: 'FloatingOrb',
      path: stableExe,
      args: ['--hidden'],
    });
  } catch (err) {
    console.error('[AutoLaunch] setup error (已忽略，不影响开机):', err);
  }
}

// ==================== 窗口创建 ====================
function getSafeWorkArea() {
  try {
    const display = screen.getPrimaryDisplay();
    if (display && display.workAreaSize && display.workAreaSize.width > 0) {
      return display.workAreaSize;
    }
  } catch {}
  return { width: 1280, height: 720 };
}

function forcePassThrough(delayMs = 0) {
  const run = () => {
    if (!win || win.isDestroyed() || penMode) return;
    try {
      win.setIgnoreMouseEvents(true, { forward: true });
    } catch (err) {
      console.error('setIgnoreMouseEvents error:', err);
    }
  };

  if (delayMs > 0) setTimeout(run, delayMs);
  else run();
}

function createWindow() {
  try {
    const { width, height } = getSafeWorkArea();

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

    const ses = win.webContents.session;
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      if (permission === 'media') return callback(true);
      callback(false);
    });
    ses.setPermissionCheckHandler((_wc, permission) => {
      return permission === 'media';
    });

    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;

      // 先开启穿透，再显示，避免开机瞬间遮挡桌面
      penMode = false;
      forcePassThrough(0);

      win.showInactive();

      // 多次补设穿透，防止显卡/桌面初始化期间首次设置未生效
      forcePassThrough(600);
      forcePassThrough(2000);
    });

    win.on('closed', () => {
      win = null;
    });

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      console.error('Renderer load failed:', code, desc);
      forcePassThrough(0);
    });
  } catch (err) {
    console.error('createWindow error:', err);
  }
}

function scheduleCreateWindow() {
  // 开机自启延迟 4 秒，等桌面/任务栏稳定后再创建全屏透明窗口
  if (isAutoStartLaunch) {
    console.log('[AutoLaunch] 开机自启模式，4 秒后创建悬浮球窗口');
    createTimer = setTimeout(() => {
      createTimer = null;
      createWindow();
    }, 4000);
  } else {
    createWindow();
  }
}

// ==================== 紧急恢复热键 ====================
function registerSafetyShortcuts() {
  try {
    globalShortcut.register('CommandOrControl+Alt+Shift+Q', () => {
      app.quit();
    });

    globalShortcut.register('CommandOrControl+Alt+Shift+P', () => {
      if (!win || win.isDestroyed()) return;
      penMode = !penMode;
      try {
        if (penMode) {
          win.setIgnoreMouseEvents(false);
        } else {
          win.setIgnoreMouseEvents(true, { forward: true });
        }
      } catch {}
    });
  } catch (err) {
    console.error('registerSafetyShortcuts error:', err);
  }
}

// ==================== IPC：窗口穿透与拖拽 ====================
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
  penMode = Boolean(enabled);
  if (!win || win.isDestroyed()) return;
  if (penMode) {
    win.setIgnoreMouseEvents(false);
  } else {
    win.setIgnoreMouseEvents(true, { forward: true });
  }
});

// ==================== 学生数据读写 ====================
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

// ==================== 配置读写 ====================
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

// ==================== 展台摄像头配置 ====================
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
    return { ok: false, needChoose: true, error: '程序路径不存在，请重新选择' };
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

// ==================== 白板程序配置与启动 ====================
ipcMain.handle('get-whiteboard-app', () => {
  const cfg = readConfig();
  return cfg.whiteboardPath || '';
});

ipcMain.handle('choose-whiteboard-app', async () => {
  const result = await dialog.showOpenDialog(win || undefined, {
    title: '选择白板程序 (.exe 或桌面快捷方式 .lnk)',
    properties: ['openFile'],
    filters: [
      { name: '白板程序或快捷方式', extensions: ['exe', 'lnk'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return null;
  const exePath = result.filePaths[0];
  const cfg = readConfig();
  cfg.whiteboardPath = exePath;
  writeConfig(cfg);
  return exePath;
});

ipcMain.handle('clear-whiteboard-app', () => {
  const cfg = readConfig();
  delete cfg.whiteboardPath;
  writeConfig(cfg);
  return true;
});

ipcMain.handle('launch-whiteboard-app', async () => {
  const cfg = readConfig();
  const targetPath = cfg.whiteboardPath;
  if (!targetPath) return { ok: false, needChoose: true };
  if (!fs.existsSync(targetPath)) {
    return { ok: false, needChoose: true, error: '白板程序路径不存在，请重新选择' };
  }

  try {
    if (targetPath.toLowerCase().endsWith('.lnk')) {
      const child = spawn('cmd.exe', ['/c', 'start', '', targetPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } else {
      const child = spawn(targetPath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();
    }
    return { ok: true, path: targetPath };
  } catch (err) {
    try {
      await shell.openPath(targetPath);
      return { ok: true, path: targetPath };
    } catch (e2) {
      return { ok: false, error: String(err || e2) };
    }
  }
});

// ==================== 自动查找并点击“体验白板” ====================
ipcMain.handle('auto-click-whiteboard-enter', async () => {
  return new Promise((resolve) => {
    const psScript = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class MouseClick {
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
    public static void LeftClick(int x, int y) {
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(50);
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(50);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }
}
"@
$root = [System.Windows.Automation.AutomationElement]::RootElement
$el = $null
try {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, "体验白板")
    $el = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
} catch {}
if ($null -eq $el) {
    try {
        $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($w in $wins) {
            try {
                $all = $w.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
                foreach ($item in $all) {
                    $n = $item.Current.Name
                    if ($n -and $n.Contains("体验白板")) {
                        $el = $item
                        break
                    }
                }
            } catch {}
            if ($null -ne $el) { break }
        }
    } catch {}
}
if ($null -ne $el) {
    $pattern = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
        Write-Output "INVOKED"
    } else {
        $rect = $el.Current.BoundingRectangle
        if ($rect.Width -gt 0 -and $rect.Height -gt 0) {
            $cx = [int]($rect.Left + $rect.Width / 2)
            $cy = [int]($rect.Top + $rect.Height / 2)
            [MouseClick]::LeftClick($cx, $cy)
            Write-Output "CLICKED"
        } else {
            Write-Output "NO_RECT"
        }
    }
} else {
    Write-Output "NOT_FOUND"
}
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, clicked: false, error: String(err) });
          return;
        }
        const out = String(stdout || '').trim();
        const clicked = out.includes('INVOKED') || out.includes('CLICKED');
        resolve({ ok: true, clicked, raw: out });
      }
    );
  });
});

// ==================== 多模态 AI 选人代理 ====================
ipcMain.handle('ai-vision-pick', async (_e, payload) => {
  try {
    const { endpoint, apiKey, model, imageBase64 } = payload || {};
    if (!endpoint || !apiKey) {
      return { ok: false, error: '未配置 AI 接口' };
    }

    const prompt = [
      '你是课堂摄像头选人助手。请观察图片中的人脸，找出画面里所有清晰可见的人，',
      '随机挑选其中一个人。返回严格 JSON，不要 markdown 代码块：',
      '{"count": 人数, "pickedIndex": 选中的序号(从1开始), "box": {"x": 0-1, "y": 0-1, "w": 0-1, "h": 0-1}, "desc": "简短描述选中的人的位置（如左一、中间）"}',
      '其中 box 为归一化坐标，x,y 是左上角，w,h 是宽高。'
    ].join('');

    const body = {
      model: model || 'gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: imageBase64 } },
          ],
        },
      ],
      temperature: 0.7,
      max_tokens: 300,
    };

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const text = await resp.text();
    if (!resp.ok) {
      return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 300)}` };
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: '接口返回非 JSON' };
    }

    const content =
      data?.choices?.[0]?.message?.content ||
      data?.output?.text ||
      data?.result ||
      '';

    let parsed = null;
    if (typeof content === 'string') {
      const m = content.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          parsed = JSON.parse(m[0]);
        } catch {}
      }
    } else if (typeof content === 'object') {
      parsed = content;
    }

    if (!parsed) {
      return { ok: false, error: 'AI 返回内容无法解析为 JSON', raw: content };
    }

    return { ok: true, data: parsed };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

// ==================== 每周四 24:00 清零 ====================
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

// ==================== 应用生命周期 ====================
if (gotTheLock) {
  app.whenReady().then(() => {
    try {
      setupAutoLaunch();
    } catch (err) {
      console.error('setupAutoLaunch outer error:', err);
    }

    registerSafetyShortcuts();
    scheduleCreateWindow();
    scheduleWeeklySettlement();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        if (createTimer) {
          clearTimeout(createTimer);
          createTimer = null;
        }
        createWindow();
      }
    });
  });

  app.on('will-quit', () => {
    try {
      globalShortcut.unregisterAll();
    } catch {}
  });

  app.on('window-all-closed', () => {
    // 保持后台运行，不随窗口销毁退出
  });
}