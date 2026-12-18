// 网页版防报错补丁
if (!window.orbAPI) {
  let mock = [
    { id: '2024001', name: '张三', todayScore: 0, totalScore: 0 },
    { id: '2024002', name: '李四', todayScore: 0, totalScore: 0 },
    { id: '2024003', name: '王五', todayScore: 0, totalScore: 0 }
  ];
  window.orbAPI = {
    setIgnoreMouseEvents: () => {},
    dragWindow: () => {},
    setPenMode: () => {},
    loadStudents: async () => [...mock],
    saveStudents: async (list) => { mock = list; return true; },
    addScore: async ({ id, delta }) => {
      const s = mock.find(x => x.id === id);
      if (s) { s.todayScore += delta; s.totalScore += delta; }
      return [...mock];
    },
    onDailySettled: () => {}
  };
}

let currentMode = 'normal';
let penTool = 'pen';
let penColor = '#ff3b30';
let penWidth = 4;
let eraserWidth = 80;

let students = [];
let dragState = null;
let isMenuOpen = false;
let modalTargetId = null;

// 穿透状态集中管理
let isIgnoring = true;
let pointerDownOnOrb = false;
let lastMouseX = window.innerWidth - 56;
let lastMouseY = window.innerHeight - 56;

let orbX = window.innerWidth - 88;
let orbY = window.innerHeight - 88;

const orb = document.getElementById('orb');
const radialMenu = document.getElementById('radial-menu');
const radialItems = document.querySelectorAll('.radial-item');
const scorePanel = document.getElementById('score-panel');
const randomPanel = document.getElementById('random-panel');
const penToolbar = document.getElementById('pen-toolbar');
const scoreModal = document.getElementById('score-modal');
const canvas = document.getElementById('overlay-canvas');
const ctx = canvas.getContext('2d');

const radius = 90;
const angles = [-45, 45, 135, -135];

function updateOrbPosition() {
  orb.style.left = `${orbX}px`;
  orb.style.top = `${orbY}px`;
  radialMenu.style.left = `${orbX}px`;
  radialMenu.style.top = `${orbY}px`;
}
updateOrbPosition();

/* ==================== 穿透状态集中控制 ==================== */
function setIgnoreMouse(ignore) {
  if (currentMode === 'pen') return; // 画笔模式由 setPenMode 统一接管
  if (isIgnoring === ignore) return;
  isIgnoring = ignore;
  window.orbAPI.setIgnoreMouseEvents(ignore, ignore ? { forward: true } : undefined);
}

function isInsideEl(el, x, y, pad = 0) {
  if (!el || el.classList.contains('hidden')) return false;
  const r = el.getBoundingClientRect();
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}

function isPointInteractive(x, y) {
  if (currentMode === 'pen') return true;
  if (pointerDownOnOrb || dragState || isMenuOpen) return true;
  if (!scoreModal.classList.contains('hidden')) return true;

  // 给悬浮球加 24px 预触发热区，提前取消穿透，避免点击来不及
  if (isInsideEl(orb, x, y, 24)) return true;
  if (isInsideEl(scorePanel, x, y, 8)) return true;
  if (isInsideEl(randomPanel, x, y, 8)) return true;
  if (isInsideEl(penToolbar, x, y, 8)) return true;
  return false;
}

/* ==================== 矢量画笔引擎 ==================== */
let strokes = [];
let historyStack = [];
let activeStroke = null;
let selectedIds = new Set();
let marquee = null;
let transformMode = null;
let transformStart = null;

function fitCanvas() {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  renderCanvas();
}
fitCanvas();
window.addEventListener('resize', () => {
  fitCanvas();
  orbX = Math.min(orbX, window.innerWidth - 74);
  orbY = Math.min(orbY, window.innerHeight - 74);
  updateOrbPosition();
});

function saveHistory() {
  historyStack.push(JSON.stringify(strokes));
  if (historyStack.length > 40) historyStack.shift();
}

function undo() {
  if (!historyStack.length) return;
  strokes = JSON.parse(historyStack.pop());
  selectedIds.clear();
  renderCanvas();
}

function clearAll() {
  if (!strokes.length) return;
  saveHistory();
  strokes = [];
  selectedIds.clear();
  renderCanvas();
}

function getStrokeLocalInfo(s) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return { minX, minY, maxX, maxY, cx, cy };
}

function transformPoint(s, p, info) {
  const dx = p.x - info.cx;
  const dy = p.y - info.cy;
  const cos = Math.cos(s.rot);
  const sin = Math.sin(s.rot);
  const rx = (dx * cos - dy * sin) * s.scale;
  const ry = (dx * sin + dy * cos) * s.scale;
  return {
    x: info.cx + rx + s.tx,
    y: info.cy + ry + s.ty
  };
}

function getStrokeWorldBounds(s) {
  const info = getStrokeLocalInfo(s);
  const corners = [
    { x: info.minX, y: info.minY },
    { x: info.maxX, y: info.minY },
    { x: info.maxX, y: info.maxY },
    { x: info.minX, y: info.maxY }
  ].map(p => transformPoint(s, p, info));

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of corners) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x);
    maxY = Math.max(maxY, c.y);
  }
  return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function getSelectionBounds() {
  if (!selectedIds.size) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let cxSum = 0, cySum = 0, count = 0;

  for (const s of strokes) {
    if (!selectedIds.has(s.id)) continue;
    const b = getStrokeWorldBounds(s);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
    const info = getStrokeLocalInfo(s);
    cxSum += info.cx + s.tx;
    cySum += info.cy + s.ty;
    count++;
  }
  return {
    minX, minY, maxX, maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    gcx: cxSum / count,
    gcy: cySum / count
  };
}

function renderCanvas() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  for (const s of strokes) {
    const info = getStrokeLocalInfo(s);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (s.type === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.lineWidth = s.width * s.scale;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width * s.scale;
    }

    if (s.points.length === 1) {
      const p = transformPoint(s, s.points[0], info);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (s.width * s.scale) / 2, 0, Math.PI * 2);
      ctx.fillStyle = s.type === 'eraser' ? 'rgba(0,0,0,1)' : s.color;
      ctx.fill();
    } else {
      ctx.beginPath();
      for (let i = 0; i < s.points.length; i++) {
        const p = transformPoint(s, s.points[i], info);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  if (marquee) {
    ctx.save();
    ctx.strokeStyle = '#4f8cff';
    ctx.fillStyle = 'rgba(79,140,255,0.15)';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    const x = Math.min(marquee.x1, marquee.x2);
    const y = Math.min(marquee.y1, marquee.y2);
    const w = Math.abs(marquee.x2 - marquee.x1);
    const h = Math.abs(marquee.y2 - marquee.y1);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  const sb = getSelectionBounds();
  if (sb && penTool === 'select') {
    ctx.save();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.strokeRect(sb.minX, sb.minY, sb.maxX - sb.minX, sb.maxY - sb.minY);

    const handles = [
      { x: sb.minX, y: sb.minY },
      { x: sb.maxX, y: sb.minY },
      { x: sb.maxX, y: sb.maxY },
      { x: sb.minX, y: sb.maxY }
    ];
    ctx.fillStyle = '#fbbf24';
    handles.forEach(h => {
      ctx.beginPath();
      ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
      ctx.fill();
    });

    const rotHandle = { x: sb.cx, y: sb.minY - 28 };
    ctx.beginPath();
    ctx.moveTo(sb.cx, sb.minY);
    ctx.lineTo(rotHandle.x, rotHandle.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(rotHandle.x, rotHandle.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#4f8cff';
    ctx.fill();
    ctx.restore();
  }
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('mousedown', (e) => {
  if (currentMode !== 'pen') return;
  e.preventDefault();
  const x = e.clientX, y = e.clientY;

  if (e.button === 2) {
    saveHistory();
    activeStroke = {
      id: Date.now() + Math.random(),
      type: 'eraser',
      color: '#000',
      width: eraserWidth,
      points: [{ x, y }],
      tx: 0, ty: 0, scale: 1, rot: 0
    };
    strokes.push(activeStroke);
    renderCanvas();
    return;
  }

  if (penTool === 'select') {
    const sb = getSelectionBounds();
    if (sb) {
      const rotH = { x: sb.cx, y: sb.minY - 28 };
      if (Math.hypot(x - rotH.x, y - rotH.y) < 14) {
        saveHistory();
        transformMode = 'rotate';
        transformStart = {
          mouseX: x, mouseY: y,
          gcx: sb.gcx, gcy: sb.gcy,
          origStrokes: JSON.parse(JSON.stringify(strokes))
        };
        return;
      }

      const corners = [
        { x: sb.minX, y: sb.minY },
        { x: sb.maxX, y: sb.minY },
        { x: sb.maxX, y: sb.maxY },
        { x: sb.minX, y: sb.maxY }
      ];
      for (const c of corners) {
        if (Math.hypot(x - c.x, y - c.y) < 14) {
          saveHistory();
          transformMode = 'scale';
          transformStart = {
            mouseX: x, mouseY: y,
            gcx: sb.gcx, gcy: sb.gcy,
            origStrokes: JSON.parse(JSON.stringify(strokes))
          };
          return;
        }
      }

      if (x >= sb.minX && x <= sb.maxX && y >= sb.minY && y <= sb.maxY) {
        saveHistory();
        transformMode = 'move';
        transformStart = {
          mouseX: x, mouseY: y,
          origStrokes: JSON.parse(JSON.stringify(strokes))
        };
        return;
      }
    }

    selectedIds.clear();
    marquee = { x1: x, y1: y, x2: x, y2: y };
    renderCanvas();
    return;
  }

  saveHistory();
  activeStroke = {
    id: Date.now() + Math.random(),
    type: penTool === 'eraser' ? 'eraser' : 'pen',
    color: penColor,
    width: penTool === 'eraser' ? eraserWidth : penWidth,
    points: [{ x, y }],
    tx: 0, ty: 0, scale: 1, rot: 0
  };
  strokes.push(activeStroke);
  renderCanvas();
});

canvas.addEventListener('mousemove', (e) => {
  if (currentMode !== 'pen') return;
  const x = e.clientX, y = e.clientY;

  if (activeStroke) {
    activeStroke.points.push({ x, y });
    renderCanvas();
    return;
  }

  if (marquee) {
    marquee.x2 = x;
    marquee.y2 = y;
    renderCanvas();
    return;
  }
  if (transformMode && transformStart) {
    const dx = x - transformStart.mouseX;
    const dy = y - transformStart.mouseY;

    if (transformMode === 'move') {
      for (let i = 0; i < strokes.length; i++) {
        if (!selectedIds.has(strokes[i].id)) continue;
        strokes[i].tx = transformStart.origStrokes[i].tx + dx;
        strokes[i].ty = transformStart.origStrokes[i].ty + dy;
      }
    } else if (transformMode === 'scale') {
      const distStart = Math.max(
        10,
        Math.hypot(transformStart.mouseX - transformStart.gcx, transformStart.mouseY - transformStart.gcy)
      );
      const distNow = Math.max(10, Math.hypot(x - transformStart.gcx, y - transformStart.gcy));
      const ratio = Math.max(0.2, distNow / distStart);

      for (let i = 0; i < strokes.length; i++) {
        if (!selectedIds.has(strokes[i].id)) continue;
        const orig = transformStart.origStrokes[i];
        const info = getStrokeLocalInfo(orig);
        const oldCx = info.cx + orig.tx;
        const oldCy = info.cy + orig.ty;
        const newCx = transformStart.gcx + (oldCx - transformStart.gcx) * ratio;
        const newCy = transformStart.gcy + (oldCy - transformStart.gcy) * ratio;
        strokes[i].scale = orig.scale * ratio;
        strokes[i].tx = newCx - info.cx;
        strokes[i].ty = newCy - info.cy;
      }
    } else if (transformMode === 'rotate') {
      const origAngle = Math.atan2(
        transformStart.mouseY - transformStart.gcy,
        transformStart.mouseX - transformStart.gcx
      );
      const curAngle = Math.atan2(y - transformStart.gcy, x - transformStart.gcx);
      const dAng = curAngle - origAngle;

      for (let i = 0; i < strokes.length; i++) {
        if (!selectedIds.has(strokes[i].id)) continue;
        const orig = transformStart.origStrokes[i];
        const info = getStrokeLocalInfo(orig);
        const oldCx = info.cx + orig.tx;
        const oldCy = info.cy + orig.ty;
        const vx = oldCx - transformStart.gcx;
        const vy = oldCy - transformStart.gcy;
        const cos = Math.cos(dAng), sin = Math.sin(dAng);
        const newCx = transformStart.gcx + (vx * cos - vy * sin);
        const newCy = transformStart.gcy + (vx * sin + vy * cos);
        strokes[i].rot = orig.rot + dAng;
        strokes[i].tx = newCx - info.cx;
        strokes[i].ty = newCy - info.cy;
      }
    }
    renderCanvas();
  }
});

canvas.addEventListener('mouseup', () => {
  activeStroke = null;
  transformMode = null;
  transformStart = null;

  if (marquee) {
    const x1 = Math.min(marquee.x1, marquee.x2);
    const y1 = Math.min(marquee.y1, marquee.y2);
    const x2 = Math.max(marquee.x1, marquee.x2);
    const y2 = Math.max(marquee.y1, marquee.y2);

    if (Math.abs(x2 - x1) > 4 || Math.abs(y2 - y1) > 4) {
      for (const s of strokes) {
        const b = getStrokeWorldBounds(s);
        if (b.maxX >= x1 && b.minX <= x2 && b.maxY >= y1 && b.minY <= y2) {
          selectedIds.add(s.id);
        }
      }
    }
    marquee = null;
    renderCanvas();
  }
});

/* ==================== 悬浮球拖拽与点击（修复版） ==================== */
orb.addEventListener('mouseenter', () => {
  if (currentMode !== 'pen') setIgnoreMouse(false);
});

orb.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  pointerDownOnOrb = true;
  setIgnoreMouse(false);

  dragState = {
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    moved: false
  };
});

window.addEventListener('mousemove', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;

  // 1. 拖拽悬浮球
  if (dragState) {
    const totalDx = e.clientX - dragState.startX;
    const totalDy = e.clientY - dragState.startY;
    if (!dragState.moved && (Math.abs(totalDx) > 3 || Math.abs(totalDy) > 3)) {
      dragState.moved = true;
    }

    if (dragState.moved) {
      const dx = e.clientX - dragState.lastX;
      const dy = e.clientY - dragState.lastY;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;

      orbX += dx;
      orbY += dy;
      orbX = Math.max(10, Math.min(window.innerWidth - 74, orbX));
      orbY = Math.max(10, Math.min(window.innerHeight - 74, orbY));
      updateOrbPosition();
    }
    setIgnoreMouse(false);
    return;
  }

  // 2. 悬停穿透判断
  if (currentMode !== 'pen') {
    const interactive = isPointInteractive(e.clientX, e.clientY);
    setIgnoreMouse(!interactive);
  }
});

window.addEventListener('mouseup', (e) => {
  if (!dragState) return;
  const wasMoved = dragState.moved;
  dragState = null;
  pointerDownOnOrb = false;

  if (!wasMoved) {
    toggleRadialMenu();
  } else if (currentMode !== 'pen') {
    setIgnoreMouse(!isPointInteractive(e.clientX, e.clientY));
  }
});

window.addEventListener('blur', () => {
  dragState = null;
  pointerDownOnOrb = false;
});

/* ==================== 轮盘菜单（修复边缘越界与穿透） ==================== */
function toggleRadialMenu(forceState) {
  const nextState = typeof forceState === 'boolean' ? forceState : !isMenuOpen;
  if (isMenuOpen === nextState) return;
  isMenuOpen = nextState;

  if (isMenuOpen) {
    setIgnoreMouse(false); // 展开期间锁定不穿透，防止移向按钮时中断
    radialMenu.classList.remove('hidden');
    requestAnimationFrame(() => {
      radialMenu.classList.add('active');
      orb.style.transform = 'scale(0.8) rotate(45deg)';
      orb.style.background = '#ef4444';

      const centerX = orbX + 32;
      const centerY = orbY + 32;
      const btnRadius = 24;
      const pad = 8;

      radialItems.forEach((item, index) => {
        const angle = angles[index] * (Math.PI / 180);
        let targetX = centerX + Math.cos(angle) * radius;
        let targetY = centerY + Math.sin(angle) * radius;

        // 防止球靠边时按钮飞出屏幕
        targetX = Math.max(btnRadius + pad, Math.min(window.innerWidth - btnRadius - pad, targetX));
        targetY = Math.max(btnRadius + pad, Math.min(window.innerHeight - btnRadius - pad, targetY));

        const dx = targetX - centerX;
        const dy = targetY - centerY;
        item.style.transform = `translate(${dx}px, ${dy}px) scale(1)`;
      });
    });
  } else {
    radialMenu.classList.remove('active');
    orb.style.transform = 'scale(1) rotate(0deg)';
    orb.style.background = 'linear-gradient(135deg, #4f8cff, #2d5bd1)';
    radialItems.forEach((item) => { item.style.transform = `translate(0, 0) scale(0)`; });
    setTimeout(() => { if (!isMenuOpen) radialMenu.classList.add('hidden'); }, 300);

    if (currentMode !== 'pen') {
      setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
    }
  }
}

radialItems.forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const mode = btn.dataset.mode;
    toggleRadialMenu(false);
    switchMode(mode);
  });
});

window.addEventListener('mousedown', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;
  if (isMenuOpen && !radialMenu.contains(e.target) && !orb.contains(e.target)) {
    toggleRadialMenu(false);
  }
});

/* ==================== 模式切换 ==================== */
function switchMode(mode) {
  exitPenModeVisual();
  hideAllPanels();
  currentMode = mode;

  if (mode === 'pen') {
    enterPenMode();
  } else if (mode === 'score') {
    scorePanel.classList.remove('hidden');
    renderStudentList();
    setIgnoreMouse(false);
  } else if (mode === 'random') {
    randomPanel.classList.remove('hidden');
    setIgnoreMouse(false);
  } else {
    setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
  }
}

function hideAllPanels() {
  scorePanel.classList.add('hidden');
  randomPanel.classList.add('hidden');
  penToolbar.classList.add('hidden');
  scoreModal.classList.add('hidden');
}

function enterPenMode() {
  penToolbar.classList.remove('hidden');
  canvas.classList.add('active');
  window.orbAPI.setPenMode(true);
  isIgnoring = false;
  penTool = 'pen';
  setPenToolActive('pen');
  renderCanvas();
}

function exitPenModeVisual() {
  canvas.classList.remove('active', 'select-mode');
  penToolbar.classList.add('hidden');
  if (currentMode === 'pen') {
    window.orbAPI.setPenMode(false);
    isIgnoring = true; // 与 main.js 的 setPenMode(false) 保持同步
  }
  activeStroke = null;
  marquee = null;
  transformMode = null;
}
penToolbar.querySelectorAll('[data-pen]').forEach((btn) => {
  btn.addEventListener('click', () => {
    penTool = btn.dataset.pen;
    setPenToolActive(penTool);
    if (penTool !== 'select') selectedIds.clear();
    canvas.classList.toggle('select-mode', penTool === 'select');
    renderCanvas();
  });
});

function setPenToolActive(tool) {
  penToolbar.querySelectorAll('[data-pen]').forEach((b) => {
    b.classList.toggle('active', b.dataset.pen === tool);
  });
}

/* ==================== 颜色与粗细控制 ==================== */
const colorPicker = document.getElementById('color-picker');
document.querySelectorAll('.swatch').forEach((sw) => {
  sw.addEventListener('click', () => {
    penColor = sw.dataset.color;
    colorPicker.value = penColor;
    document.querySelectorAll('.swatch').forEach(b => b.classList.toggle('active', b === sw));
  });
});
colorPicker.addEventListener('input', (e) => {
  penColor = e.target.value;
  document.querySelectorAll('.swatch').forEach(b =>
    b.classList.toggle('active', b.dataset.color.toLowerCase() === penColor.toLowerCase())
  );
});

const penWidthInput = document.getElementById('pen-width');
const penWidthVal = document.getElementById('pen-width-val');
penWidthInput.addEventListener('input', (e) => {
  penWidth = Number(e.target.value);
  penWidthVal.textContent = penWidth;
});

const eraserWidthInput = document.getElementById('eraser-width');
const eraserWidthVal = document.getElementById('eraser-width-val');
eraserWidthInput.addEventListener('input', (e) => {
  eraserWidth = Number(e.target.value);
  eraserWidthVal.textContent = eraserWidth;
});

document.getElementById('undo-btn').addEventListener('click', undo);
document.getElementById('clear-btn').addEventListener('click', clearAll);
document.getElementById('exit-pen').addEventListener('click', () => switchMode('normal'));

/* ==================== 积分管理 ==================== */
async function loadStudents() {
  students = await window.orbAPI.loadStudents();
  if (!students.length) {
    students = [
      { id: '2024001', name: '张三', todayScore: 0, totalScore: 0 },
      { id: '2024002', name: '李四', todayScore: 0, totalScore: 0 },
      { id: '2024003', name: '王五', todayScore: 0, totalScore: 0 },
    ];
    await window.orbAPI.saveStudents(students);
  }
  renderStudentList();
}

function renderStudentList(keyword = '') {
  const listEl = document.getElementById('student-list');
  const kw = keyword.trim().toLowerCase();
  const filtered = students.filter(
    (s) => s.id.toLowerCase().includes(kw) || s.name.toLowerCase().includes(kw)
  );

  listEl.innerHTML = filtered.map((s) => `
    <div class="student-row" data-id="${s.id}" data-name="${s.name}">
      <div class="avatar">${s.name.slice(0, 1)}</div>
      <div class="stu-info">
        <div class="stu-name">${s.name}</div>
        <div class="stu-id">学号：${s.id}</div>
      </div>
      <div class="stu-score">本周 +${s.todayScore || 0}<br>累计 ${s.totalScore || 0}</div>
    </div>`).join('');

  listEl.querySelectorAll('.student-row').forEach((row) => {
    row.addEventListener('click', () => {
      openScoreModal(row.dataset.id, row.dataset.name);
    });
  });
}

function openScoreModal(id, name) {
  modalTargetId = id;
  document.getElementById('modal-student-name').textContent = name;
  document.getElementById('modal-student-id').textContent = `学号：${id}`;
  document.getElementById('custom-delta').value = '';
  scoreModal.classList.remove('hidden');
  setIgnoreMouse(false); // 弹窗全屏遮罩，必须保持交互
}

function closeScoreModal() {
  scoreModal.classList.add('hidden');
  modalTargetId = null;
  if (currentMode !== 'pen') {
    setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
  }
}

async function applyScore(delta) {
  if (!modalTargetId || !Number.isFinite(delta) || delta === 0) return;
  students = await window.orbAPI.addScore({ id: modalTargetId, delta });
  closeScoreModal();
  renderStudentList(document.getElementById('search-input').value);
}

scoreModal.querySelectorAll('.quick-btns button').forEach((btn) => {
  btn.addEventListener('click', () => applyScore(Number(btn.dataset.delta)));
});

document.getElementById('confirm-custom').addEventListener('click', () => {
  const val = Number(document.getElementById('custom-delta').value);
  if (Number.isFinite(val) && val !== 0) applyScore(val);
});

document.getElementById('close-modal').addEventListener('click', closeScoreModal);
document.getElementById('search-input').addEventListener('input', (e) => renderStudentList(e.target.value));
document.getElementById('close-score').addEventListener('click', () => switchMode('normal'));

/* ==================== 随机选人 ==================== */
document.getElementById('pick-btn').addEventListener('click', () => {
  const resultEl = document.getElementById('pick-result');
  if (!students.length) { resultEl.textContent = '暂无学生名单'; return; }
  const count = Math.max(1, Math.min(5, parseInt(document.getElementById('pick-count').value, 10) || 1));
  const pool = [...students];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  resultEl.textContent = pool.slice(0, Math.min(count, pool.length)).map((s) => s.name).join('、');
});

document.getElementById('close-random').addEventListener('click', () => switchMode('normal'));

window.orbAPI.onDailySettled(async () => {
  await loadStudents();
  if (currentMode === 'score') renderStudentList();
});

loadStudents();