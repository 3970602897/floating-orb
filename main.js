const { app, BrowserWindow, ipcMain, screen, dialog, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile, execFileSync } = require('child_process');

let win = null;
let penMode = false;
let createTimer = null;
let passThroughTimers = [];
let isQuitting = false;
let pendingSecondInstance = false;

// 触屏兼容：窗口形状裁剪模式
let shapeMode = false;
let lastInteractiveRects = [];

const isAutoStartLaunch = process.argv.includes('--hidden');

function writeLog(msg) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(
      path.join(dir, 'app.log'),
      `[${new Date().toLocaleString()}] ${msg}\n`,
      'utf8'
    );
  } catch {}
}

process.on('uncaughtException', (err) => {
  writeLog('uncaughtException: ' + (err && err.stack ? err.stack : String(err)));
});

process.on('unhandledRejection', (reason) => {
  writeLog('unhandledRejection: ' + String(reason));
});

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (isQuitting) return;
    clearCreateTimer();

    if (!app.isReady()) {
      pendingSecondInstance = true;
      return;
    }

    BrowserWindow.getAllWindows().forEach((w) => {
      if (!w.isDestroyed()) w.destroy();
    });
    win = null;
    penMode = false;
    shapeMode = false;
    lastInteractiveRects = [];
    clearPassThroughTimers();
    createWindow();
  });

  const getStudentsFile = () => path.join(app.getPath('userData'), 'students.json');
  const getConfigFile = () => path.join(app.getPath('userData'), 'config.json');
  const getHistoryFile = () => path.join(app.getPath('userData'), 'history.json');

  const RUN_REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  const RUN_VALUE_NAME = 'FloatingOrb';

  function isTempPortablePath(exePath) {
    if (!exePath) return true;
    const p = String(exePath).toLowerCase();
    return (
      p.includes('\\appdata\\local\\temp\\') ||
      p.includes('\\windows\\temp\\')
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

  function deleteRunValue(name) {
    try {
      execFileSync(
        'reg.exe',
        ['delete', RUN_REG_KEY, '/v', name, '/f'],
        { windowsHide: true, stdio: 'ignore' }
      );
    } catch {}
  }

  function queryRunValue(name) {
    try {
      const out = execFileSync(
        'reg.exe',
        ['query', RUN_REG_KEY, '/v', name],
        { windowsHide: true, encoding: 'utf8' }
      );
      return String(out || '');
    } catch {
      return '';
    }
  }

  function writeRunValue(name, exePath) {
    try {
      const cmdValue = `"${exePath}" --hidden`;
      execFileSync(
        'reg.exe',
        ['add', RUN_REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', cmdValue, '/f'],
        { windowsHide: true, stdio: 'ignore' }
      );
      return true;
    } catch (err) {
      writeLog('writeRunValue error: ' + String(err));
      return false;
    }
  }

  function cleanupInvalidAutoLaunch() {
    try {
      deleteRunValue('floating-teacher-orb');
      const existing = queryRunValue(RUN_VALUE_NAME);
      if (!existing) return;
      const lower = existing.toLowerCase();
      const hasTemp =
        lower.includes('\\appdata\\local\\temp\\') ||
        lower.includes('\\windows\\temp\\');
      const hasExe = lower.includes('.exe');
      if (hasTemp || !hasExe) {
        deleteRunValue(RUN_VALUE_NAME);
        writeLog('已清理无效开机启动项');
      }
    } catch (err) {
      writeLog('cleanupInvalidAutoLaunch error: ' + String(err));
    }
  }

  function setupAutoLaunch() {
    try {
      cleanupInvalidAutoLaunch();
      const stableExe = resolveStableExePath();
      if (!stableExe) {
        writeLog('当前为临时运行路径，跳过开机自启注册');
        return;
      }
      deleteRunValue(RUN_VALUE_NAME);
      const ok = writeRunValue(RUN_VALUE_NAME, stableExe);
      writeLog(`开机自启注册${ok ? '成功' : '失败'}: ${stableExe}`);
    } catch (err) {
      writeLog('setupAutoLaunch error: ' + String(err));
    }
  }

  function clearCreateTimer() {
    if (createTimer) {
      clearTimeout(createTimer);
      createTimer = null;
    }
  }

  function clearPassThroughTimers() {
    passThroughTimers.forEach((t) => clearTimeout(t));
    passThroughTimers = [];
  }

  function schedulePassThrough(delayMs) {
    const timer = setTimeout(() => forcePassThroughNow(), delayMs);
    passThroughTimers.push(timer);
  }

  function forcePassThroughNow() {
    if (!win || win.isDestroyed() || penMode || isQuitting || shapeMode) return;
    try {
      win.setIgnoreMouseEvents(true, { forward: true });
    } catch (err) {
      writeLog('setIgnoreMouseEvents error: ' + String(err));
    }
  }

  function getSafeWorkArea() {
    try {
      const display = screen.getPrimaryDisplay();
      if (display && display.workArea && display.workArea.width > 0) {
        return display.workArea;
      }
    } catch {}
    return { x: 0, y: 0, width: 1280, height: 720 };
  }

  function createWindow() {
    try {
      if (isQuitting) return;
      if (win && !win.isDestroyed()) {
        forcePassThroughNow();
        return;
      }

      clearPassThroughTimers();
      shapeMode = false;
      lastInteractiveRects = [];
      const area = getSafeWorkArea();

      win = new BrowserWindow({
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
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
        if (!win || win.isDestroyed() || isQuitting) return;
        penMode = false;
        forcePassThroughNow();
        win.showInactive();
        schedulePassThrough(600);
        schedulePassThrough(2000);
        writeLog('悬浮球窗口已显示');
      });

      win.on('closed', () => {
        win = null;
        shapeMode = false;
        lastInteractiveRects = [];
        clearPassThroughTimers();
      });

      win.webContents.on('did-fail-load', (_e, code, desc) => {
        writeLog(`Renderer load failed: ${code} ${desc}`);
        forcePassThroughNow();
      });
    } catch (err) {
      writeLog('createWindow error: ' + String(err));
    }
  }

  function scheduleCreateWindow() {
    if (isAutoStartLaunch) {
      writeLog('开机自启模式，延迟 4 秒创建窗口');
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
      globalShortcut.register('CommandOrControl+Alt+Shift+Q', () => {
        isQuitting = true;
        app.quit();
      });
      globalShortcut.register('CommandOrControl+Alt+Shift+P', () => {
        if (!win || win.isDestroyed()) return;
        penMode = !penMode;
        try {
          if (penMode) win.setIgnoreMouseEvents(false);
          else if (!shapeMode) win.setIgnoreMouseEvents(true, { forward: true });
        } catch {}
      });
    } catch (err) {
      writeLog('registerSafetyShortcuts error: ' + String(err));
    }
  }

  // ==================== 触屏兼容：可交互区域形状 ====================
  function applyInteractiveShape(rects) {
    if (!win || win.isDestroyed()) return;

    if (!Array.isArray(rects) || !rects.length) {
      try {
        if (typeof win.setShape === 'function') win.setShape([]);
      } catch {}
      shapeMode = false;
      lastInteractiveRects = [];
      try {
        win.setIgnoreMouseEvents(true, { forward: true });
      } catch {}
      return;
    }

    const cleaned = rects
      .map((r) => ({
        x: Math.max(0, Math.round(Number(r.x) || 0)),
        y: Math.max(0, Math.round(Number(r.y) || 0)),
        width: Math.max(1, Math.round(Number(r.width) || 1)),
        height: Math.max(1, Math.round(Number(r.height) || 1)),
      }))
      .filter((r) => r.width > 0 && r.height > 0);

    try {
      if (typeof win.setShape === 'function') {
        win.setShape(cleaned);
        win.setIgnoreMouseEvents(false);
        shapeMode = true;
        lastInteractiveRects = cleaned;
      } else {
        shapeMode = false;
        // 回退：非穿透模式，由渲染层 hover 控制
        win.setIgnoreMouseEvents(false);
      }
    } catch (err) {
      writeLog('setShape failed, fallback: ' + String(err));
      shapeMode = false;
      try {
        win.setShape([]);
      } catch {}
      try {
        win.setIgnoreMouseEvents(false);
      } catch {}
    }
  }

  ipcMain.on('set-interactive-rects', (_e, rects) => {
    applyInteractiveShape(rects);
  });

  ipcMain.on('set-ignore-mouse-events', (_event, ignore, options) => {
    if (!win || win.isDestroyed()) return;
    if (shapeMode) {
      // 形状模式下由 setShape 决定命中区域，始终不整窗穿透
      try { win.setIgnoreMouseEvents(false); } catch {}
      return;
    }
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

    if (penMode) {
      try {
        if (shapeMode && typeof win.setShape === 'function') {
          const [w, h] = win.getContentSize();
          win.setShape([{ x: 0, y: 0, width: w, height: h }]);
          win.setIgnoreMouseEvents(false);
        } else {
          win.setIgnoreMouseEvents(false);
        }
      } catch {}
    } else {
      try {
        if (shapeMode && lastInteractiveRects.length && typeof win.setShape === 'function') {
          win.setShape(lastInteractiveRects);
          win.setIgnoreMouseEvents(false);
        } else if (!shapeMode) {
          win.setIgnoreMouseEvents(true, { forward: true });
        }
      } catch {}
    }
  });

  // ==================== 数据 ====================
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
  ipcMain.handle('clear-history', () => { writeHistory([]); return []; });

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
      return await new Promise((resolve) => {
        const child = spawn(exePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
        child.once('error', (err) => resolve({ ok: false, error: err.message || String(err) }));
        child.once('spawn', () => {
          child.unref();
          resolve({ ok: true, path: exePath });
        });
      });
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // ==================== 白板 ====================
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

  // ==================== AI ====================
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

  // ==================== 周清算 ====================
  function formatDateTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function getMostRecentThursdayMidnight(now = new Date()) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const day = d.getDay();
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
        if (last > 0 || hasNonZero) archiveAndResetWeekly();
        else {
          cfg.lastWeeklyReset = recentTarget;
          writeConfig(cfg);
        }
      }
    } catch (err) {
      writeLog('checkMissedWeeklyReset error: ' + String(err));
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
      if (isQuitting) return;
      archiveAndResetWeekly();
      if (win && !win.isDestroyed()) win.webContents.send('daily-settled');
      scheduleWeeklySettlement();
    }, delay);
  }

  app.whenReady().then(() => {
    try { setupAutoLaunch(); } catch (e) { writeLog('setupAutoLaunch outer: ' + String(e)); }
    checkMissedWeeklyReset();
    registerSafetyShortcuts();
    scheduleWeeklySettlement();

    if (pendingSecondInstance) {
      pendingSecondInstance = false;
      createWindow();
    } else {
      scheduleCreateWindow();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && !isQuitting) {
        clearCreateTimer();
        createWindow();
      }
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    clearCreateTimer();
    clearPassThroughTimers();
  });

  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch {}
  });

  app.on('window-all-closed', () => {});
}