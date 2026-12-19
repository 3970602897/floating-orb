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
      const s = mock.find(x => String(x.id) === String(id));
      if (s) { s.todayScore += Number(delta); s.totalScore += Number(delta); }
      return [...mock];
    },
    getDocumentCamera: async () => '',
    chooseDocumentCamera: async () => null,
    clearDocumentCamera: async () => true,
    launchDocumentCamera: async () => ({ ok: false, needChoose: true }),
    getWhiteboardApp: async () => '',
    chooseWhiteboardApp: async () => null,
    clearWhiteboardApp: async () => true,
    launchWhiteboardApp: async () => ({ ok: false, needChoose: true }),
    autoClickWhiteboardEnter: async () => ({ ok: true, clicked: false }),
    aiVisionPick: async () => ({ ok: false, error: '网页版不支持' }),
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

let isIgnoring = true;
let pointerDownOnOrb = false;
let lastMouseX = window.innerWidth - 56;
let lastMouseY = window.innerHeight - 56;

let orbX = window.innerWidth - 88;
let orbY = window.innerHeight - 88;

let cameraStream = null;
let selectedCameraId = localStorage.getItem('orb-camera-id') || '';

let lastDetectedFaces = [];
let pickedFaceIndex = -1;
let faceApiReady = false;
let faceApiLoading = false;

let wbTimer = null;
let wbCancelled = false;

const orb = document.getElementById('orb');
const radialMenu = document.getElementById('radial-menu');
const wheelSvg = document.getElementById('wheel-svg');
const wheelCenter = document.getElementById('wheel-center');
const wheelItems = document.querySelectorAll('.wheel-item');
const scorePanel = document.getElementById('score-panel');
const randomPanel = document.getElementById('random-panel');
const penToolbar = document.getElementById('pen-toolbar');
const scoreModal = document.getElementById('score-modal');
const cameraChoice = document.getElementById('camera-choice');
const cameraPreview = document.getElementById('camera-preview');
const cameraVideo = document.getElementById('camera-video');
const cameraOverlay = document.getElementById('camera-overlay');
const cameraWrap = document.getElementById('camera-video-wrap');
const cameraDeviceSelect = document.getElementById('camera-device-select');
const cameraMirror = document.getElementById('camera-mirror');
const aiPickBanner = document.getElementById('ai-pick-banner');
const aiStatusText = document.getElementById('ai-status-text');
const aiConfigModal = document.getElementById('ai-config-modal');
const whiteboardToast = document.getElementById('whiteboard-toast');
const wbToastClose = document.getElementById('wb-toast-close');
const canvas = document.getElementById('overlay-canvas');
const ctx = canvas.getContext('2d');

const WHEEL_SIZE = 360;
const WHEEL_CENTER = 180;
const R_IN = 64;
const R_OUT = 178;
const SECTORS = 8;

function formatScore(n) {
  const v = Number(n || 0);
  return v > 0 ? `+${v}` : `${v}`;
}

/* ==================== 轮盘 SVG（8分区） ==================== */
function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function buildWheelSvg() {
  const step = 360 / SECTORS;
  let html = `
    <defs>
      <linearGradient id="sectorGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="55%" stop-color="#f6f7f9"/>
        <stop offset="100%" stop-color="#e9ecf2"/>
      </linearGradient>
      <radialGradient id="wheelGlow" cx="50%" cy="50%" r="50%">
        <stop offset="70%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="#eef1f6"/>
      </radialGradient>
    </defs>
    <circle cx="180" cy="180" r="179" fill="url(#wheelGlow)"/>
  `;

  for (let i = 0; i < SECTORS; i++) {
    const startDeg = -90 + i * step;
    const endDeg = -90 + (i + 1) * step;
    const p1 = polarToCartesian(WHEEL_CENTER, WHEEL_CENTER, R_OUT, startDeg);
    const p2 = polarToCartesian(WHEEL_CENTER, WHEEL_CENTER, R_OUT, endDeg);
    const p3 = polarToCartesian(WHEEL_CENTER, WHEEL_CENTER, R_IN, endDeg);
    const p4 = polarToCartesian(WHEEL_CENTER, WHEEL_CENTER, R_IN, startDeg);
    const path = `M ${p1.x} ${p1.y} A ${R_OUT} ${R_OUT} 0 0 1 ${p2.x} ${p2.y} L ${p3.x} ${p3.y} A ${R_IN} ${R_IN} 0 0 0 ${p4.x} ${p4.y} Z`;
    html += `<path class="wheel-sector" data-idx="${i}" d="${path}"/>`;
  }

  html += `<circle cx="180" cy="180" r="177.5" fill="none" stroke="rgba(255,255,255,0.9)" stroke-width="2"/>`;
  wheelSvg.innerHTML = html;

  wheelSvg.querySelectorAll('.wheel-sector').forEach((sec) => {
    sec.addEventListener('click', () => {
      const idx = Number(sec.dataset.idx);
      const item = wheelItems[idx];
      if (item) handleWheelAction(item.dataset.action);
    });
  });
}

function positionWheelItems() {
  const step = 360 / SECTORS;
  const radius = 118;
  wheelItems.forEach((item, index) => {
    const centerDeg = -90 + (index + 0.5) * step;
    const pos = polarToCartesian(WHEEL_CENTER, WHEEL_CENTER, radius, centerDeg);
    item.style.left = `${pos.x}px`;
    item.style.top = `${pos.y}px`;
    item.style.transform = 'translate(-50%, -50%)';
  });
}

buildWheelSvg();
positionWheelItems();

/* ==================== 位置与穿透 ==================== */
function updateOrbPosition() {
  orb.style.left = `${orbX}px`;
  orb.style.top = `${orbY}px`;
}
updateOrbPosition();

function updateWheelPosition() {
  const orbCx = orbX + 32;
  const orbCy = orbY + 32;
  const half = WHEEL_SIZE / 2;
  const pad = 8;
  const cx = Math.max(half + pad, Math.min(window.innerWidth - half - pad, orbCx));
  const cy = Math.max(half + pad, Math.min(window.innerHeight - half - pad, orbCy));
  radialMenu.style.left = `${cx - half}px`;
  radialMenu.style.top = `${cy - half}px`;
}

function setIgnoreMouse(ignore) {
  if (currentMode === 'pen') return;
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
  if (!cameraChoice.classList.contains('hidden')) return true;
  if (!cameraPreview.classList.contains('hidden')) return true;
  if (!aiConfigModal.classList.contains('hidden')) return true;
  if (!whiteboardToast.classList.contains('hidden')) return true;

  if (isInsideEl(orb, x, y, 24)) return true;
  if (isInsideEl(radialMenu, x, y, 8)) return true;
  if (isInsideEl(scorePanel, x, y, 8)) return true;
  if (isInsideEl(randomPanel, x, y, 8)) return true;
  if (isInsideEl(penToolbar, x, y, 8)) return true;
  return false;
}

/* ==================== 矢量画板引擎 ==================== */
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
  if (isMenuOpen) updateWheelPosition();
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
    ctx.strokeStyle = '#3b82f6';
    ctx.fillStyle = 'rgba(59,130,246,0.15)';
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
    ctx.fillStyle = '#3b82f6';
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

/* ==================== 悬浮球拖拽与点击 ==================== */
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

/* ==================== 轮盘开关与动作 ==================== */
function toggleRadialMenu(forceState) {
  const nextState = typeof forceState === 'boolean' ? forceState : !isMenuOpen;
  if (isMenuOpen === nextState) return;
  isMenuOpen = nextState;

  if (isMenuOpen) {
    setIgnoreMouse(false);
    updateWheelPosition();
    radialMenu.classList.remove('hidden');
    requestAnimationFrame(() => {
      radialMenu.classList.add('active');
    });
    orb.style.opacity = '0.25';
  } else {
    radialMenu.classList.remove('active');
    orb.style.opacity = '1';
    setTimeout(() => {
      if (!isMenuOpen) radialMenu.classList.add('hidden');
    }, 220);
    if (currentMode !== 'pen') {
      setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
    }
  }
}

wheelCenter.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleRadialMenu(false);
});

function handleWheelAction(action) {
  toggleRadialMenu(false);

  if (action === 'normal') {
    switchMode('normal');
  } else if (action === 'pen') {
    switchMode('pen');
    setPenTool('pen');
  } else if (action === 'eraser') {
    switchMode('pen');
    setPenTool('eraser');
  } else if (action === 'score') {
    switchMode('score');
  } else if (action === 'random') {
    switchMode('random');
  } else if (action === 'camera') {
    openCameraChoice();
  } else if (action === 'whiteboard') {
    startWhiteboardFlow();
  } else if (action === 'undo') {
    undo();
  }
}

wheelItems.forEach((item) => {
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    handleWheelAction(item.dataset.action);
  });
});

window.addEventListener('mousedown', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;
  if (isMenuOpen && !radialMenu.contains(e.target) && !orb.contains(e.target)) {
    toggleRadialMenu(false);
  }
});

/* ==================== 白板流程 ==================== */
async function startWhiteboardFlow(forceChoose = false) {
  hideAllPanels();
  currentMode = 'normal';

  let wbPath = await window.orbAPI.getWhiteboardApp();
  if (forceChoose || !wbPath) {
    wbPath = await window.orbAPI.chooseWhiteboardApp();
    if (!wbPath) return;
  }

  wbCancelled = false;
  whiteboardToast.classList.remove('hidden');
  setIgnoreMouse(false);

  const launchRes = await window.orbAPI.launchWhiteboardApp();
  if (launchRes && launchRes.needChoose) {
    const picked = await window.orbAPI.chooseWhiteboardApp();
    if (!picked) {
      stopWhiteboardFlow();
      return;
    }
    const retry = await window.orbAPI.launchWhiteboardApp();
    if (!retry.ok) {
      stopWhiteboardFlow();
      alert('启动白板程序失败：' + (retry.error || '未知错误'));
      return;
    }
  } else if (launchRes && !launchRes.ok) {
    stopWhiteboardFlow();
    alert('启动白板程序失败：' + (launchRes.error || '未知错误'));
    return;
  }

  if (wbTimer) clearTimeout(wbTimer);
  wbTimer = setTimeout(async () => {
    if (wbCancelled) return;
    try {
      await window.orbAPI.autoClickWhiteboardEnter();
    } catch (err) {
      console.warn('autoClickWhiteboardEnter failed:', err);
    }
    stopWhiteboardFlow(false);
  }, 3000);
}

function stopWhiteboardFlow(restorePassThrough = true) {
  wbCancelled = true;
  if (wbTimer) {
    clearTimeout(wbTimer);
    wbTimer = null;
  }
  whiteboardToast.classList.add('hidden');
  if (restorePassThrough && currentMode !== 'pen') {
    setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
  }
}

wbToastClose.addEventListener('click', (e) => {
  e.stopPropagation();
  stopWhiteboardFlow(true);
});

/* ==================== 摄像头功能 ==================== */
function openCameraChoice() {
  hideAllPanels();
  currentMode = 'normal';
  cameraChoice.classList.remove('hidden');
  setIgnoreMouse(false);
  refreshDocCameraStatus();
}

document.getElementById('close-camera-choice').addEventListener('click', () => {
  cameraChoice.classList.add('hidden');
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
});

async function refreshDocCameraStatus() {
  const path = await window.orbAPI.getDocumentCamera();
  const el = document.getElementById('doc-camera-status');
  if (!el) return;
  if (path) {
    const name = path.split(/[\\/]/).pop();
    el.textContent = `当前：${name}`;
  } else {
    el.textContent = '尚未选择 exe';
  }
}

async function enumerateVideoDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'videoinput');
  } catch {
    return [];
  }
}

function populateCameraSelect(devices, currentId) {
  if (!cameraDeviceSelect) return;
  if (!devices.length) {
    cameraDeviceSelect.innerHTML = '<option value="">未检测到摄像头</option>';
    return;
  }
  cameraDeviceSelect.innerHTML = devices.map((d, i) => {
    const label = d.label || `摄像头 ${i + 1}`;
    return `<option value="${d.deviceId}" ${d.deviceId === currentId ? 'selected' : ''}>${label}</option>`;
  }).join('');
}

async function openFrontCamera(preferredId = '') {
  try {
    stopCameraStream();

    const targetId = preferredId || selectedCameraId;
    let stream = null;

    if (targetId) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: targetId } },
          audio: false
        });
      } catch {
        stream = null;
      }
    }

    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user' },
          audio: false
        });
      } catch {
        stream = null;
      }
    }

    if (!stream) {
      const devices = await enumerateVideoDevices();
      const prefer = devices.find(d => /讯飞|iflytek|usb/i.test(d.label || '')) || devices[0];
      stream = await navigator.mediaDevices.getUserMedia({
        video: prefer && prefer.deviceId ? { deviceId: { exact: prefer.deviceId } } : true,
        audio: false
      });
    }

    cameraStream = stream;
    cameraVideo.srcObject = stream;
    cameraPreview.classList.remove('hidden');
    setIgnoreMouse(false);

    clearCameraOverlay();

    const devices = await enumerateVideoDevices();
    const track = stream.getVideoTracks()[0];
    const settings = track ? track.getSettings() : {};
    const currentId = settings.deviceId || targetId || '';
    populateCameraSelect(devices, currentId);

    if (currentId) {
      selectedCameraId = currentId;
      localStorage.setItem('orb-camera-id', currentId);
    }

    setTimeout(syncOverlaySize, 100);
  } catch (err) {
    alert(
      '无法打开前置摄像头：' +
      (err && err.message ? err.message : err) +
      '\n请检查 Windows 设置 → 隐私 → 相机 是否允许桌面应用访问相机，以及讯飞 USB 摄像头是否已插好。'
    );
  }
}

function stopCameraStream() {
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }
}

function closeFrontCamera() {
  stopCameraStream();
  cameraVideo.srcObject = null;
  cameraPreview.classList.add('hidden');
  clearCameraOverlay();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

document.getElementById('btn-front-camera').addEventListener('click', async () => {
  cameraChoice.classList.add('hidden');
  await openFrontCamera();
});

document.getElementById('close-camera-preview').addEventListener('click', closeFrontCamera);

cameraDeviceSelect.addEventListener('change', async (e) => {
  const id = e.target.value;
  if (!id) return;
  selectedCameraId = id;
  localStorage.setItem('orb-camera-id', id);
  await openFrontCamera(id);
});

cameraMirror.addEventListener('change', () => {
  cameraVideo.classList.toggle('no-mirror', !cameraMirror.checked);
  drawCameraOverlay();
});

/* ---------- 展台摄像头 exe ---------- */
const btnDocCamera = document.getElementById('btn-doc-camera');
let docLongPressTimer = null;
let docLongPressed = false;

btnDocCamera.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  docLongPressed = false;
  clearTimeout(docLongPressTimer);
  docLongPressTimer = setTimeout(async () => {
    docLongPressed = true;
    const exePath = await window.orbAPI.chooseDocumentCamera();
    if (exePath) {
      cameraChoice.classList.add('hidden');
      const res = await window.orbAPI.launchDocumentCamera();
      if (!res.ok) alert('启动展台程序失败：' + (res.error || '未知错误'));
    }
  }, 650);
});

btnDocCamera.addEventListener('mouseup', async () => {
  clearTimeout(docLongPressTimer);
  if (docLongPressed) return;

  const res = await window.orbAPI.launchDocumentCamera();
  if (res.needChoose) {
    const exePath = await window.orbAPI.chooseDocumentCamera();
    if (exePath) {
      cameraChoice.classList.add('hidden');
      const launched = await window.orbAPI.launchDocumentCamera();
      if (!launched.ok) alert('启动展台程序失败：' + (launched.error || '未知错误'));
    }
  } else {
    cameraChoice.classList.add('hidden');
    if (!res.ok) alert('启动展台程序失败：' + (res.error || '未知错误'));
  }
});

btnDocCamera.addEventListener('mouseleave', () => {
  clearTimeout(docLongPressTimer);
});

/* ==================== AI 选人 ==================== */
function syncOverlaySize() {
  if (!cameraOverlay || !cameraWrap) return;
  const rect = cameraWrap.getBoundingClientRect();
  if (rect.width && rect.height) {
    cameraOverlay.width = Math.round(rect.width);
    cameraOverlay.height = Math.round(rect.height);
    drawCameraOverlay();
  }
}
window.addEventListener('resize', syncOverlaySize);

function clearCameraOverlay() {
  lastDetectedFaces = [];
  pickedFaceIndex = -1;
  if (aiPickBanner) {
    aiPickBanner.classList.add('hidden');
    aiPickBanner.textContent = '';
  }
  if (aiStatusText) {
    aiStatusText.textContent = '点击“AI选人”自动识别人像并抽取一人';
  }
  drawCameraOverlay();
}

function mapVideoBoxToOverlay(box) {
  const vw = cameraVideo.videoWidth;
  const vh = cameraVideo.videoHeight;
  const rw = cameraOverlay.width;
  const rh = cameraOverlay.height;
  if (!vw || !vh || !rw || !rh) return null;

  const scale = Math.max(rw / vw, rh / vh);
  const dw = vw * scale;
  const dh = vh * scale;
  const ox = (rw - dw) / 2;
  const oy = (rh - dh) / 2;

  let x = ox + box.x * scale;
  let y = oy + box.y * scale;
  let w = box.w * scale;
  let h = box.h * scale;

  if (cameraMirror.checked) {
    x = rw - (x + w);
  }
  return { x, y, w, h };
}

function drawCameraOverlay() {
  if (!cameraOverlay) return;
  const octx = cameraOverlay.getContext('2d');
  octx.clearRect(0, 0, cameraOverlay.width, cameraOverlay.height);

  if (!lastDetectedFaces.length) return;

  lastDetectedFaces.forEach((f, idx) => {
    const mapped = mapVideoBoxToOverlay(f);
    if (!mapped) return;
    const isPicked = idx === pickedFaceIndex;

    octx.save();
    octx.lineWidth = isPicked ? 3.5 : 2;
    octx.strokeStyle = isPicked ? '#22c55e' : '#38bdf8';
    octx.fillStyle = isPicked ? 'rgba(34,197,94,0.16)' : 'rgba(56,189,248,0.10)';

    const pad = isPicked ? 4 : 0;
    const x = mapped.x - pad;
    const y = mapped.y - pad;
    const w = mapped.w + pad * 2;
    const h = mapped.h + pad * 2;

    octx.beginPath();
    octx.roundRect(x, y, w, h, 8);
    octx.fill();
    octx.stroke();

    const label = isPicked ? `AI 选中 #${idx + 1}` : `人像 #${idx + 1}`;
    octx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    const tw = octx.measureText(label).width + 12;
    const ty = Math.max(2, y - 22);
    octx.fillStyle = isPicked ? '#16a34a' : 'rgba(15,23,42,0.85)';
    octx.beginPath();
    octx.roundRect(x, ty, tw, 20, 6);
    octx.fill();

    octx.fillStyle = '#ffffff';
    octx.fillText(label, x + 6, ty + 14);
    octx.restore();
  });
}

function detectFacesLocalBySkin() {
  const vw = cameraVideo.videoWidth;
  const vh = cameraVideo.videoHeight;
  if (!vw || !vh) return [];

  const sw = 160;
  const sh = Math.max(60, Math.round(sw * vh / vw));
  const off = document.createElement('canvas');
  off.width = sw;
  off.height = sh;
  const octx = off.getContext('2d', { willReadFrequently: true });
  octx.drawImage(cameraVideo, 0, 0, sw, sh);

  const img = octx.getImageData(0, 0, sw, sh);
  const data = img.data;
  const total = sw * sh;
  const mask = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];

    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

    const isSkin =
      r > 55 && g > 30 && b > 15 &&
      r > g && r > b &&
      cb >= 77 && cb <= 135 &&
      cr >= 133 && cr <= 180;

    if (isSkin) mask[i] = 1;
  }

  const visited = new Uint8Array(total);
  const comps = [];
  const stack = [];

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = y * sw + x;
      if (!mask[idx] || visited[idx]) continue;

      let minX = x, minY = y, maxX = x, maxY = y, area = 0;
      stack.length = 0;
      stack.push(idx);
      visited[idx] = 1;

      while (stack.length) {
        const cur = stack.pop();
        const cy = Math.floor(cur / sw);
        const cx = cur % sw;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= sw || ny >= sh) continue;
            const ni = ny * sw + nx;
            if (mask[ni] && !visited[ni]) {
              visited[ni] = 1;
              stack.push(ni);
            }
          }
        }
      }

      comps.push({ minX, minY, maxX, maxY, area });
    }
  }

  const scaleX = vw / sw;
  const scaleY = vh / sh;

  const candidates = [];
  for (const c of comps) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    const aspect = w / h;

    if (c.area < total * 0.01) continue;
    if (w < 12 || h < 14) continue;
    if (aspect < 0.45 || aspect > 1.8) continue;
    if (c.area / (w * h) < 0.25) continue;

    const padX = w * 0.15;
    const padY = h * 0.2;

    const x = Math.max(0, (c.minX - padX) * scaleX);
    const y = Math.max(0, (c.minY - padY) * scaleY);
    const bw = Math.min(vw - x, (w + padX * 2) * scaleX);
    const bh = Math.min(vh - y, (h + padY * 2) * scaleY);

    candidates.push({
      x, y, w: bw, h: bh,
      score: c.area * (1 - Math.abs((x + bw / 2) / vw - 0.5) * 0.6)
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const merged = [];
  for (const cand of candidates) {
    const overlap = merged.some(m => {
      const ix1 = Math.max(m.x, cand.x);
      const iy1 = Math.max(m.y, cand.y);
      const ix2 = Math.min(m.x + m.w, cand.x + cand.w);
      const iy2 = Math.min(m.y + m.h, cand.y + cand.h);
      if (ix2 <= ix1 || iy2 <= iy1) return false;
      const inter = (ix2 - ix1) * (iy2 - iy1);
      return inter > 0.25 * Math.min(m.w * m.h, cand.w * cand.h);
    });
    if (!overlap) merged.push(cand);
    if (merged.length >= 6) break;
  }

  return merged;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('script load failed'));
    document.head.appendChild(s);
  });
}

async function ensureFaceApi() {
  if (faceApiReady && window.faceapi) return true;
  if (faceApiLoading) return false;
  faceApiLoading = true;

  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500));
    await Promise.race([
      loadScript('https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/dist/face-api.min.js'),
      timeout
    ]);

    const MODEL_URL = 'https://cdn.jsdelivr.net/gh/vladmandic/face-api@master/model';
    await window.faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);

    faceApiReady = true;
    faceApiLoading = false;
    return true;
  } catch {
    faceApiLoading = false;
    return false;
  }
}

async function detectFacesWithFaceApi() {
  const ok = await ensureFaceApi();
  if (!ok || !window.faceapi) return null;

  try {
    const detections = await window.faceapi.detectAllFaces(
      cameraVideo,
      new window.faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.35 })
    );

    return detections.map(d => ({
      x: d.box.x,
      y: d.box.y,
      w: d.box.width,
      h: d.box.height,
      score: d.score
    }));
  } catch {
    return null;
  }
}

function captureVideoFrameBase64() {
  const vw = cameraVideo.videoWidth;
  const vh = cameraVideo.videoHeight;
  if (!vw || !vh) return null;

  const maxW = 640;
  const scale = Math.min(1, maxW / vw);
  const cw = Math.round(vw * scale);
  const ch = Math.round(vh * scale);

  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const cctx = c.getContext('2d');
  cctx.drawImage(cameraVideo, 0, 0, cw, ch);
  return c.toDataURL('image/jpeg', 0.78);
}

async function tryCloudAiPick() {
  const cfg = JSON.parse(localStorage.getItem('orb-ai-config') || '{}');
  if (!cfg.endpoint || !cfg.apiKey) return null;

  const imageBase64 = captureVideoFrameBase64();
  if (!imageBase64) return null;

  aiStatusText.textContent = '正在请求多模态 AI 识别画面中的人…';

  const res = await window.orbAPI.aiVisionPick({
    endpoint: cfg.endpoint,
    apiKey: cfg.apiKey,
    model: cfg.model,
    imageBase64
  });

  if (!res || !res.ok || !res.data) {
    console.warn('Cloud AI failed:', res && res.error);
    return null;
  }

  const d = res.data;
  const box = d.box;
  if (!box) return null;

  const vw = cameraVideo.videoWidth;
  const vh = cameraVideo.videoHeight;

  const bx = Number(box.x) * vw;
  const by = Number(box.y) * vh;
  const bw = Number(box.w) * vw;
  const bh = Number(box.h) * vh;

  if (!Number.isFinite(bx) || !Number.isFinite(by) || bw <= 0 || bh <= 0) return null;

  return {
    faces: [{ x: bx, y: by, w: bw, h: bh, score: 1 }],
    pickedIndex: 0,
    count: Number(d.count) || 1,
    desc: d.desc || ''
  };
}

async function runAiPickPerson() {
  if (!cameraStream || cameraPreview.classList.contains('hidden')) {
    alert('请先打开前置摄像头');
    return;
  }
  if (!cameraVideo.videoWidth) {
    alert('摄像头画面还在初始化，请稍候再试');
    return;
  }

  const btn = document.getElementById('ai-pick-btn');
  btn.disabled = true;
  btn.textContent = '识别中…';
  aiPickBanner.classList.add('hidden');

  try {
    const cloud = await tryCloudAiPick();
    if (cloud && cloud.faces.length) {
      lastDetectedFaces = cloud.faces;
      pickedFaceIndex = 0;
      showAiPickResult(`AI 选中：${cloud.desc || '画面中的人'}`, cloud.faces.length, cloud.pickedIndex);
      drawCameraOverlay();
      return;
    }

    let faces = await detectFacesWithFaceApi();

    if (!faces || !faces.length) {
      faces = detectFacesLocalBySkin();
    }

    lastDetectedFaces = faces;

    if (!faces.length) {
      pickedFaceIndex = -1;
      aiStatusText.textContent = '未检测到人像，请让人脸正对摄像头';
      aiPickBanner.classList.remove('hidden');
      aiPickBanner.textContent = '未检测到人像，请调整位置后重试';
      drawCameraOverlay();
      return;
    }

    const picked = Math.floor(Math.random() * faces.length);
    pickedFaceIndex = picked;

    showAiPickResult(
      `AI 选中：画面第 ${picked + 1} 人（共检测到 ${faces.length} 人）`,
      faces.length,
      picked
    );
    drawCameraOverlay();
  } catch (err) {
    console.error(err);
    aiStatusText.textContent = 'AI 选人出错：' + (err && err.message ? err.message : err);
  } finally {
    btn.disabled = false;
    btn.textContent = '🤖 AI选人';
  }
}

function showAiPickResult(text, totalCount, pickedIdx) {
  aiPickBanner.classList.remove('hidden');
  aiPickBanner.textContent = text;
  aiStatusText.textContent = `已检测到 ${totalCount} 人，选中第 ${pickedIdx + 1} 人`;
}

document.getElementById('ai-pick-btn').addEventListener('click', runAiPickPerson);
document.getElementById('ai-clear-btn').addEventListener('click', clearCameraOverlay);

function openAiConfig() {
  const cfg = JSON.parse(localStorage.getItem('orb-ai-config') || '{}');
  document.getElementById('ai-endpoint').value = cfg.endpoint || '';
  document.getElementById('ai-model').value = cfg.model || '';
  document.getElementById('ai-apikey').value = cfg.apiKey || '';
  aiConfigModal.classList.remove('hidden');
  setIgnoreMouse(false);
}

function closeAiConfig() {
  aiConfigModal.classList.add('hidden');
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

document.getElementById('open-ai-config').addEventListener('click', openAiConfig);
document.getElementById('close-ai-config').addEventListener('click', closeAiConfig);

document.getElementById('save-ai-config').addEventListener('click', () => {
  const cfg = {
    endpoint: document.getElementById('ai-endpoint').value.trim(),
    model: document.getElementById('ai-model').value.trim(),
    apiKey: document.getElementById('ai-apikey').value.trim()
  };
  localStorage.setItem('orb-ai-config', JSON.stringify(cfg));
  closeAiConfig();
});

document.getElementById('clear-ai-config').addEventListener('click', () => {
  localStorage.removeItem('orb-ai-config');
  document.getElementById('ai-endpoint').value = '';
  document.getElementById('ai-model').value = '';
  document.getElementById('ai-apikey').value = '';
  closeAiConfig();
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
  cameraChoice.classList.add('hidden');
  aiConfigModal.classList.add('hidden');
}

function enterPenMode() {
  closeFrontCamera();
  penToolbar.classList.remove('hidden');
  canvas.classList.add('active');
  window.orbAPI.setPenMode(true);
  isIgnoring = false;
  renderCanvas();
}

function exitPenModeVisual() {
  canvas.classList.remove('active', 'select-mode');
  penToolbar.classList.add('hidden');
  if (currentMode === 'pen') {
    window.orbAPI.setPenMode(false);
    isIgnoring = true;
  }
  activeStroke = null;
  marquee = null;
  transformMode = null;
}

function setPenTool(tool) {
  penTool = tool;
  penToolbar.querySelectorAll('[data-pen]').forEach((b) => {
    b.classList.toggle('active', b.dataset.pen === tool);
  });
  if (penTool !== 'select') selectedIds.clear();
  canvas.classList.toggle('select-mode', penTool === 'select');
  renderCanvas();
}

penToolbar.querySelectorAll('[data-pen]').forEach((btn) => {
  btn.addEventListener('click', () => setPenTool(btn.dataset.pen));
});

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

/* ==================== 积分管理（含加分与扣分） ==================== */
async function loadStudents() {
  students = await window.orbAPI.loadStudents();
  if (!Array.isArray(students)) students = [];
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
    (s) => String(s.id).toLowerCase().includes(kw) || String(s.name).toLowerCase().includes(kw)
  );

  listEl.innerHTML = filtered.map((s) => {
    const today = Number(s.todayScore || 0);
    const total = Number(s.totalScore || 0);
    const color = (today < 0 || total < 0) ? '#dc2626' : '#10b981';
    return `
    <div class="student-row" data-id="${s.id}" data-name="${s.name}">
      <div class="avatar">${String(s.name).slice(0, 1)}</div>
      <div class="stu-info">
        <div class="stu-name">${s.name}</div>
        <div class="stu-id">学号：${s.id}</div>
      </div>
      <div class="stu-score" style="color:${color}">
        本周 ${formatScore(today)}<br>累计 ${formatScore(total)}
      </div>
    </div>`;
  }).join('');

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

  const stu = students.find(s => String(s.id) === String(id));
  const today = Number(stu?.todayScore || 0);
  const total = Number(stu?.totalScore || 0);
  const scoreEl = document.getElementById('modal-student-score');
  if (scoreEl) {
    scoreEl.textContent = `当前：本周 ${formatScore(today)} / 累计 ${formatScore(total)}`;
  }

  document.getElementById('custom-delta').value = '';
  scoreModal.classList.remove('hidden');
  setIgnoreMouse(false);
}

function closeScoreModal() {
  scoreModal.classList.add('hidden');
  modalTargetId = null;
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

async function applyScore(delta) {
  const d = Number(delta);
  if (!modalTargetId || !Number.isFinite(d) || d === 0) return;

  try {
    const updated = await window.orbAPI.addScore({ id: modalTargetId, delta: d });
    if (Array.isArray(updated) && updated.length) {
      students = updated;
    } else {
      const s = students.find(x => String(x.id) === String(modalTargetId));
      if (s) {
        s.todayScore = Number(s.todayScore || 0) + d;
        s.totalScore = Number(s.totalScore || 0) + d;
      }
    }
  } catch (err) {
    console.error('addScore error:', err);
  }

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