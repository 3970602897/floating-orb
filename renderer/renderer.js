// 网页版防报错补丁
if (!window.orbAPI) {
  let mock = [
    { id: '2024001', name: '张三', todayScore: 0, totalScore: 0 },
    { id: '2024002', name: '李四', todayScore: 0, totalScore: 0 },
    { id: '2024003', name: '王五', todayScore: 0, totalScore: 0 }
  ];
  let mockHistory = [];
  window.orbAPI = {
    setIgnoreMouseEvents: () => {},
    setInteractiveRects: () => {},
    dragWindow: () => {},
    setPenMode: () => {},
    loadStudents: async () => [...mock],
    saveStudents: async (list) => { mock = list; return true; },
    addScore: async ({ id, delta }) => {
      const s = mock.find(x => String(x.id) === String(id));
      if (s) { s.todayScore += Number(delta); s.totalScore += Number(delta); }
      return [...mock];
    },
    loadHistory: async () => [...mockHistory],
    clearHistory: async () => { mockHistory = []; return []; },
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
let penTool = 'pen'; // pen | eraser | select | lasso
let penColor = '#ff3b30';
let penWidth = 4;
let eraserWidth = 80;

let students = [];
let dragState = null;
let isMenuOpen = false;
let modalTargetId = null;
let modalTargetKind = 'student';
let scoreMode = localStorage.getItem('orb-score-mode') || 'individual';
let groups = JSON.parse(localStorage.getItem('orb-score-groups') || 'null') || [
  {id:'g1',name:'第一组',members:[],todayScore:0,totalScore:0},{id:'g2',name:'第二组',members:[],todayScore:0,totalScore:0},
  {id:'g3',name:'第三组',members:[],todayScore:0,totalScore:0},{id:'g4',name:'第四组',members:[],todayScore:0,totalScore:0}
];
// 兼容旧数据：确保每组都有 members 数组
groups = groups.map(g => ({ ...g, members: Array.isArray(g.members) ? g.members : [] }));
let draggingOrbShape = false;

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

let pointerPos = null;
let tempEraserActive = false;
let activePointerId = null;

// 选区/圈选
let selectedIds = new Set();
let marquee = null;
let lassoPath = [];
let lassoDrawing = false;

// 排行榜
let lbMode = null;
let lbHideTimer = null;
let lbRandomTimer = null;
let lbNoonShownToday = false; // 午间全榜当天是否已弹过（只弹一次）

const orb = document.getElementById('orb');
const radialMenu = document.getElementById('radial-menu');
const wheelSvg = document.getElementById('wheel-svg');
const wheelCenter = document.getElementById('wheel-center');
const wheelItems = document.querySelectorAll('.wheel-item');
const scorePanel = document.getElementById('score-panel');
const randomPanel = document.getElementById('random-panel');
const penToolbar = document.getElementById('pen-toolbar');
const scoreModal = document.getElementById('score-modal');
const manageModal = document.getElementById('manage-modal');
const historyModal = document.getElementById('history-modal');
const confirmClearModal = document.getElementById('confirm-clear-history');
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
const leaderboardWidget = document.getElementById('leaderboard-widget');
const lbTitle = document.getElementById('lb-title');
const lbList = document.getElementById('lb-list');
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

/* ==================== 触屏可交互区域 ==================== */
let shapeRaf = null;
function isAnyModalOpen() {
  return [scoreModal, manageModal, historyModal, confirmClearModal, cameraChoice, aiConfigModal]
    .some(el => el && !el.classList.contains('hidden'));
}

function updateInteractiveShape() {
  if (!window.orbAPI || !window.orbAPI.setInteractiveRects) return;
  if (shapeRaf) cancelAnimationFrame(shapeRaf);
  shapeRaf = requestAnimationFrame(() => {
    shapeRaf = null;
    const rects = [];
    const full = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };

    if (currentMode === 'pen' || isAnyModalOpen() || draggingOrbShape) {
      window.orbAPI.setInteractiveRects([full]);
      return;
    }

    const orbRect = orb.getBoundingClientRect();
    rects.push({
      x: orbRect.left - 12,
      y: orbRect.top - 12,
      width: orbRect.width + 24,
      height: orbRect.height + 24
    });

    if (isMenuOpen) {
      const r = radialMenu.getBoundingClientRect();
      if (r.width > 0) rects.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }

    [scorePanel, randomPanel, penToolbar, cameraPreview, whiteboardToast].forEach(el => {
      if (!el || el.classList.contains('hidden')) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0) rects.push({ x: r.left - 6, y: r.top - 6, width: r.width + 12, height: r.height + 12 });
    });

    if (lbMode === 'all' && !leaderboardWidget.classList.contains('hidden')) {
      const r = leaderboardWidget.getBoundingClientRect();
      if (r.width > 0) rects.push({ x: r.left, y: r.top, width: r.width, height: r.height });
    }

    window.orbAPI.setInteractiveRects(rects);
  });
}

/* ==================== 轮盘 ==================== */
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
    sec.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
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
  updateInteractiveShape();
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
  if (isAnyModalOpen()) return true;
  if (!whiteboardToast.classList.contains('hidden')) return true;
  if (lbMode === 'all' && isInsideEl(leaderboardWidget, x, y, 6)) return true;

  if (isInsideEl(orb, x, y, 24)) return true;
  if (isInsideEl(radialMenu, x, y, 8)) return true;
  if (isInsideEl(scorePanel, x, y, 8)) return true;
  if (isInsideEl(randomPanel, x, y, 8)) return true;
  if (isInsideEl(penToolbar, x, y, 8)) return true;
  if (isInsideEl(cameraPreview, x, y, 8)) return true;
  return false;
}

/* ==================== 矢量画板引擎 ==================== */
let strokes = [];
let historyStack = [];
let activeStroke = null;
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
  updateInteractiveShape();
});

function snapshotState() {
  return JSON.stringify({
    strokes,
    selected: [...selectedIds],
    lasso: lassoPath
  });
}

function saveHistory() {
  historyStack.push(snapshotState());
  if (historyStack.length > 50) historyStack.shift();
}

function restoreSnapshot(snapshot) {
  const data = JSON.parse(snapshot);
  strokes = Array.isArray(data.strokes) ? data.strokes : [];
  selectedIds = new Set(Array.isArray(data.selected) ? data.selected : []);
  lassoPath = Array.isArray(data.lasso) ? data.lasso : [];
  marquee = null;
  transformMode = null;
  transformStart = null;
  activeStroke = null;
  lassoDrawing = false;
  tempEraserActive = false;
  renderCanvas();
}

function undo() {
  if (!historyStack.length) return;
  restoreSnapshot(historyStack.pop());
}

function clearAll() {
  if (!strokes.length && !lassoPath.length) return;
  saveHistory();
  strokes = [];
  selectedIds.clear();
  lassoPath = [];
  marquee = null;
  renderCanvas();
}

function deleteSelected() {
  if (!selectedIds.size) return;
  saveHistory();
  strokes = strokes.filter(s => !selectedIds.has(s.id));
  selectedIds.clear();
  lassoPath = [];
  renderCanvas();
}

function isSelectionTool() {
  return penTool === 'select' || penTool === 'lasso';
}

function getStrokeLocalInfo(s) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of s.points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function transformPoint(s, p, info) {
  const dx = p.x - info.cx;
  const dy = p.y - info.cy;
  const cos = Math.cos(s.rot), sin = Math.sin(s.rot);
  const rx = (dx * cos - dy * sin) * s.scale * (s.scaleX || 1);
  const ry = (dx * sin + dy * cos) * s.scale * (s.scaleY || 1);
  return { x: info.cx + rx + s.tx, y: info.cy + ry + s.ty };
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
  if (!count) return null;
  return {
    minX, minY, maxX, maxY,
    cx: (minX + maxX) / 2, cy: (minY + maxY) / 2,
    gcx: cxSum / count, gcy: cySum / count
  };
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function smoothClosedLasso(points) {
  if (!points || points.length < 4) return points || [];
  let result=points.map(p=>({x:p.x,y:p.y}));
  for(let pass=0;pass<2;pass++){
    const next=[];
    for(let i=0;i<result.length;i++){
      const a=result[i],b=result[(i+1)%result.length];
      next.push({x:a.x*.75+b.x*.25,y:a.y*.75+b.y*.25},{x:a.x*.25+b.x*.75,y:a.y*.25+b.y*.75});
    }
    result=next;
  }
  return result;
}
function selectStrokesInLasso(poly) {
  selectedIds.clear(); if(!poly||poly.length<3)return;
  saveHistory();
  const polygon=smoothClosedLasso(poly), replacements=[];
  for(const stroke of strokes){
    if(!stroke.points||stroke.points.length<2){replacements.push(stroke);continue;}
    const info=getStrokeLocalInfo(stroke),chunks=[];let current=null;
    const add=(pt,inside)=>{
      if(!current||current.inside!==inside){current={inside,points:[]};chunks.push(current);}
      const last=current.points[current.points.length-1];
      if(!last||Math.hypot(pt.x-last.x,pt.y-last.y)>.5)current.points.push(pt);
    };
    for(let i=0;i<stroke.points.length-1;i++){
      const a=transformPoint(stroke,stroke.points[i],info),b=transformPoint(stroke,stroke.points[i+1],info);
      const steps=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/4));
      for(let j=0;j<=steps;j++){
        if(i&&j===0)continue;
        const t=j/steps,pt={x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
        add(pt,pointInPolygon(pt.x,pt.y,polygon));
      }
    }
    const valid=chunks.filter(c=>c.points.length>1);
    if(!valid.some(c=>c.inside)){replacements.push(stroke);continue;}
    for(const chunk of valid){
      const clone=JSON.parse(JSON.stringify(stroke));clone.id=Date.now()+Math.random();
      clone.points=chunk.points;clone.tx=0;clone.ty=0;clone.scale=1;clone.scaleX=1;clone.scaleY=1;clone.rot=0;clone._worldPoints=true;
      replacements.push(clone);if(chunk.inside)selectedIds.add(clone.id);
    }
  }
  strokes=replacements;
}

function drawEraserPreview() {
  if (currentMode !== 'pen' || !pointerPos) return;
  const activeEraser = penTool === 'eraser' || tempEraserActive;
  if (!activeEraser) return;
  const r = eraserWidth / 2;
  if (r <= 0) return;

  ctx.save();
  ctx.beginPath();
  ctx.arc(pointerPos.x, pointerPos.y, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.9)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.fillStyle = 'rgba(59, 130, 246, 0.10)';
  ctx.fill();
  ctx.restore();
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
      ctx.lineWidth = s.width * s.scale * Math.sqrt((s.scaleX || 1) * (s.scaleY || 1));
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width * s.scale * Math.sqrt((s.scaleX || 1) * (s.scaleY || 1));
    }

    if (s.points.length === 1) {
      const p = transformPoint(s, s.points[0], info);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (s.width * s.scale * Math.sqrt((s.scaleX || 1) * (s.scaleY || 1))) / 2, 0, Math.PI * 2);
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

  // 圈选路径（保留圈住状态）
  if (lassoPath.length > 1) {
    ctx.save();
    ctx.beginPath();
    const previewPath=lassoDrawing?lassoPath:smoothClosedLasso(lassoPath);
    if(previewPath.length){
      ctx.moveTo(previewPath[0].x,previewPath[0].y);
      for(let i=1;i<previewPath.length;i++){const a=previewPath[i-1],b=previewPath[i];ctx.quadraticCurveTo(a.x,a.y,(a.x+b.x)/2,(a.y+b.y)/2);}
      if(!lassoDrawing&&previewPath.length>2){const a=previewPath[previewPath.length-1],b=previewPath[0];ctx.quadraticCurveTo(a.x,a.y,(a.x+b.x)/2,(a.y+b.y)/2);ctx.closePath();}
    }
    ctx.strokeStyle = '#8b5cf6';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 4]);
    ctx.fillStyle = 'rgba(139, 92, 246, 0.10)';
    if (!lassoDrawing && lassoPath.length > 2) ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 框选矩形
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

  // 选中框 + 手柄
  const sb = getSelectionBounds();
  if (sb && isSelectionTool()) {
    ctx.save();
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.strokeRect(sb.minX, sb.minY, sb.maxX - sb.minX, sb.maxY - sb.minY);
    const handles = [
      { x: sb.minX, y: sb.minY }, { x: sb.maxX, y: sb.minY },
      { x: sb.maxX, y: sb.maxY }, { x: sb.minX, y: sb.maxY }
    ];
    ctx.fillStyle = '#fbbf24';
    handles.forEach(h=>ctx.fillRect(h.x-5,h.y-5,10,10));
    const rotHandle = { x: sb.cx, y: sb.minY - 44 };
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

  drawEraserPreview();
}

/* ==================== 画布触屏/鼠标统一 pointer 逻辑 ==================== */
canvas.addEventListener('contextmenu', e => e.preventDefault());

function startTemporaryEraser(x, y) {
  tempEraserActive = true;
  saveHistory();
  activeStroke = {
    id: Date.now() + Math.random(),
    type: 'eraser',
    color: '#000',
    width: eraserWidth,
    points: [{ x, y }],
    tx: 0, ty: 0, scale: 1, scaleX:1, scaleY:1, rot: 0
  };
  strokes.push(activeStroke);
  renderCanvas();
}

function beginTransformIfNeeded(x, y) {
  const sb = getSelectionBounds();
  if (!sb) return false;

  const rotH = { x: sb.cx, y: sb.minY - 44 };
  if (Math.hypot(x - rotH.x, y - rotH.y) < 18) {
    saveHistory();
    transformMode = 'rotate';
    transformStart = {
      mouseX: x, mouseY: y,
      gcx: sb.gcx, gcy: sb.gcy,
      origStrokes: JSON.parse(JSON.stringify(strokes))
    };
    return true;
  }

  const handles = [
    {x:sb.minX,y:sb.minY,mode:'scale'}, {x:sb.maxX,y:sb.minY,mode:'scale'},
    {x:sb.maxX,y:sb.maxY,mode:'scale'}, {x:sb.minX,y:sb.maxY,mode:'scale'},
    {x:sb.cx,y:sb.minY,mode:'stretchY'}, {x:sb.maxX,y:sb.cy,mode:'stretchX'},
    {x:sb.cx,y:sb.maxY,mode:'stretchY'}, {x:sb.minX,y:sb.cy,mode:'stretchX'}
  ];
  for (const handle of handles) {
    if (Math.hypot(x-handle.x,y-handle.y)<18) {
      saveHistory();
      transformMode = handle.mode;
      transformStart = {
        mouseX: x, mouseY: y,
        gcx: sb.gcx, gcy: sb.gcy,
        origStrokes: JSON.parse(JSON.stringify(strokes))
      };
      return true;
    }
  }

  if (x >= sb.minX - 8 && x <= sb.maxX + 8 && y >= sb.minY - 8 && y <= sb.maxY + 8) {
    saveHistory();
    transformMode = 'move';
    transformStart = {
      mouseX: x, mouseY: y,
      origStrokes: JSON.parse(JSON.stringify(strokes))
    };
    return true;
  }

  return false;
}

function handleCanvasDown(x, y) {
  if (isSelectionTool()) {
    if (beginTransformIfNeeded(x, y)) return;

    selectedIds.clear();
    marquee = null;
    lassoPath = [];
    lassoDrawing = false;

    if (penTool === 'select') {
      marquee = { x1: x, y1: y, x2: x, y2: y };
    } else {
      lassoPath = [{ x, y }];
      lassoDrawing = true;
    }
    renderCanvas();
    return;
  }

  saveHistory();
  activeStroke = {
    id: Date.now() + Math.random(),
    type: penTool === 'eraser' ? 'eraser' : 'pen',
    color: penTool === 'eraser' ? '#000' : penColor,
    width: penTool === 'eraser' ? eraserWidth : penWidth,
    points: [{ x, y }],
    tx: 0, ty: 0, scale: 1, scaleX:1, scaleY:1, rot: 0
  };
  strokes.push(activeStroke);
  renderCanvas();
}

canvas.addEventListener('pointerdown', (e) => {
  if (currentMode !== 'pen') return;
  if (activePointerId !== null) return;
  if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;

  e.preventDefault();
  e.stopPropagation();
  activePointerId = e.pointerId;
  try { canvas.setPointerCapture(e.pointerId); } catch {}

  pointerPos = { x: e.clientX, y: e.clientY };

  if (e.button === 2) {
    startTemporaryEraser(e.clientX, e.clientY);
    return;
  }

  handleCanvasDown(e.clientX, e.clientY);
});

canvas.addEventListener('pointermove', (e) => {
  if (currentMode !== 'pen') return;
  pointerPos = { x: e.clientX, y: e.clientY };

  if (activePointerId !== null && e.pointerId !== activePointerId) return;
  if (activePointerId === null && e.pointerType === 'touch') return;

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

  if (lassoDrawing) {
    const last = lassoPath[lassoPath.length - 1];
    if (!last || Math.hypot(x - last.x, y - last.y) >= 2) {
      lassoPath.push({ x, y });
    }
    renderCanvas();
    return;
  }

  if (transformMode && transformStart) {
    const dx = x - transformStart.mouseX;
    const dy = y - transformStart.mouseY;

    if (transformMode === 'move') {
      strokes.forEach((s, i) => {
        if (!selectedIds.has(s.id)) return;
        s.tx = transformStart.origStrokes[i].tx + dx;
        s.ty = transformStart.origStrokes[i].ty + dy;
      });
    } else if (transformMode === 'scale') {
      const distStart = Math.max(10, Math.hypot(transformStart.mouseX - transformStart.gcx, transformStart.mouseY - transformStart.gcy));
      const distNow = Math.max(10, Math.hypot(x - transformStart.gcx, y - transformStart.gcy));
      const ratio = Math.max(0.2, distNow / distStart);
      strokes.forEach((s, i) => {
        if (!selectedIds.has(s.id)) return;
        const orig = transformStart.origStrokes[i];
        const info = getStrokeLocalInfo(orig);
        const oldCx = info.cx + orig.tx;
        const oldCy = info.cy + orig.ty;
        const newCx = transformStart.gcx + (oldCx - transformStart.gcx) * ratio;
        const newCy = transformStart.gcy + (oldCy - transformStart.gcy) * ratio;
        s.scale = orig.scale * ratio;
        s.tx = newCx - info.cx;
        s.ty = newCy - info.cy;
      });
    } else if (transformMode === 'stretchX' || transformMode === 'stretchY') {
      const axis = transformMode === 'stretchX' ? 'x' : 'y';
      const startCoord = axis === 'x' ? transformStart.mouseX : transformStart.mouseY;
      const nowCoord = axis === 'x' ? x : y;
      const centerCoord = axis === 'x' ? transformStart.gcx : transformStart.gcy;
      const ratio = Math.max(0.15, Math.abs(nowCoord-centerCoord) / Math.max(10,Math.abs(startCoord-centerCoord)));
      strokes.forEach((st,i)=>{
        if(!selectedIds.has(st.id))return;
        const orig=transformStart.origStrokes[i], info=getStrokeLocalInfo(orig);
        const oldCx=info.cx+orig.tx, oldCy=info.cy+orig.ty;
        st.scale=orig.scale;
        st.scaleX=(orig.scaleX||1)*(axis==='x'?ratio:1);
        st.scaleY=(orig.scaleY||1)*(axis==='y'?ratio:1);
        st.tx=axis==='x' ? transformStart.gcx+(oldCx-transformStart.gcx)*ratio-info.cx : orig.tx;
        st.ty=axis==='y' ? transformStart.gcy+(oldCy-transformStart.gcy)*ratio-info.cy : orig.ty;
      });
    } else if (transformMode === 'rotate') {
      const origAngle = Math.atan2(transformStart.mouseY - transformStart.gcy, transformStart.mouseX - transformStart.gcx);
      const curAngle = Math.atan2(y - transformStart.gcy, x - transformStart.gcx);
      const dAng = curAngle - origAngle;
      const cos = Math.cos(dAng), sin = Math.sin(dAng);
      strokes.forEach((s, i) => {
        if (!selectedIds.has(s.id)) return;
        const orig = transformStart.origStrokes[i];
        const info = getStrokeLocalInfo(orig);
        const oldCx = info.cx + orig.tx;
        const oldCy = info.cy + orig.ty;
        const vx = oldCx - transformStart.gcx;
        const vy = oldCy - transformStart.gcy;
        const newCx = transformStart.gcx + (vx * cos - vy * sin);
        const newCy = transformStart.gcy + (vx * sin + vy * cos);
        s.rot = orig.rot + dAng;
        s.tx = newCx - info.cx;
        s.ty = newCy - info.cy;
      });
    }
    renderCanvas();
    return;
  }

  if (penTool === 'eraser' || tempEraserActive) {
    renderCanvas();
  }
});

function finishCanvasPointer(e) {
  if (activePointerId === null) return;
  if (e.pointerId !== activePointerId) return;

  activePointerId = null;
  try { canvas.releasePointerCapture(e.pointerId); } catch {}

  if (tempEraserActive) tempEraserActive = false;

  if (activeStroke) {
    activeStroke = null;
    renderCanvas();
    return;
  }

  if (marquee) {
    const x1 = Math.min(marquee.x1, marquee.x2);
    const y1 = Math.min(marquee.y1, marquee.y2);
    const x2 = Math.max(marquee.x1, marquee.x2);
    const y2 = Math.max(marquee.y1, marquee.y2);
    if (Math.abs(x2 - x1) > 4 || Math.abs(y2 - y1) > 4) {
      selectedIds.clear();
      for (const s of strokes) {
        const b = getStrokeWorldBounds(s);
        if (b.maxX >= x1 && b.minX <= x2 && b.maxY >= y1 && b.minY <= y2) {
          selectedIds.add(s.id);
        }
      }
    }
    marquee = null;
    renderCanvas();
    return;
  }

  if (lassoDrawing) {
    lassoDrawing = false;
    selectStrokesInLasso(lassoPath);
    renderCanvas();
    return;
  }

  transformMode = null;
  transformStart = null;
  renderCanvas();
}

canvas.addEventListener('pointerup', finishCanvasPointer);
canvas.addEventListener('pointercancel', finishCanvasPointer);
canvas.addEventListener('pointerleave', () => {
  if (activePointerId === null) {
    pointerPos = null;
    tempEraserActive = false;
    if (currentMode === 'pen') renderCanvas();
  }
});

// 阻止触屏浏览器手势打断画布
window.addEventListener('touchmove', (e) => {
  if (currentMode === 'pen') e.preventDefault();
}, { passive: false });

/* ==================== 悬浮球拖拽（触屏 + 鼠标统一） ==================== */
orb.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();

  pointerDownOnOrb = true;
  setIgnoreMouse(false);
  draggingOrbShape = true;
  updateInteractiveShape();

  dragState = {
    pointerId: e.pointerId,
    pointerType: e.pointerType,
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    lastY: e.clientY,
    moved: false
  };
  try { orb.setPointerCapture(e.pointerId); } catch {}
});

window.addEventListener('pointermove', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;

  if (dragState && e.pointerId === dragState.pointerId) {
    const totalDx = e.clientX - dragState.startX;
    const totalDy = e.clientY - dragState.startY;
    const threshold = dragState.pointerType === 'touch' ? 10 : 3;
    if (!dragState.moved && Math.hypot(totalDx, totalDy) > threshold) {
      dragState.moved = true;
    }

    if (dragState.moved) {
      const dx = e.clientX - dragState.lastX;
      const dy = e.clientY - dragState.lastY;
      dragState.lastX = e.clientX;
      dragState.lastY = e.clientY;

      orbX = Math.max(10, Math.min(window.innerWidth - 74, orbX + dx));
      orbY = Math.max(10, Math.min(window.innerHeight - 74, orbY + dy));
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

window.addEventListener('pointerup', (e) => {
  if (!dragState || e.pointerId !== dragState.pointerId) return;

  const wasMoved = dragState.moved;
  dragState = null;
  pointerDownOnOrb = false;
  draggingOrbShape = false;
  updateInteractiveShape();

  if (!wasMoved) {
    toggleRadialMenu();
  } else if (currentMode !== 'pen') {
    setIgnoreMouse(!isPointInteractive(e.clientX, e.clientY));
  }
});

window.addEventListener('pointercancel', (e) => {
  if (dragState && e.pointerId === dragState.pointerId) {
    dragState = null;
    pointerDownOnOrb = false;
    draggingOrbShape = false;
    updateInteractiveShape();
  }
});

/* ==================== 轮盘与动作 ==================== */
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
      updateInteractiveShape();
    });
    orb.style.opacity = '0.25';
  } else {
    radialMenu.classList.remove('active');
    orb.style.opacity = '1';
    setTimeout(() => {
      if (!isMenuOpen) {
        radialMenu.classList.add('hidden');
        updateInteractiveShape();
      }
    }, 220);
    if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
  }
  updateInteractiveShape();
}

wheelCenter.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  toggleRadialMenu(false);
});

function handleWheelAction(action) {
  toggleRadialMenu(false);
  if (action === 'normal') switchMode('normal');
  else if (action === 'pen') { switchMode('pen'); setPenTool('pen'); }
  else if (action === 'eraser') { switchMode('pen'); setPenTool('eraser'); }
  else if (action === 'score') switchMode('score');
  else if (action === 'random') switchMode('random');
  else if (action === 'camera') openCameraChoice();
  else if (action === 'whiteboard') startWhiteboardFlow();
  else if (action === 'undo') undo();
}

wheelItems.forEach((item) => {
  item.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleWheelAction(item.dataset.action);
  });
});

window.addEventListener('pointerdown', (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;
  if (isMenuOpen && !radialMenu.contains(e.target) && !orb.contains(e.target)) {
    toggleRadialMenu(false);
  }
}, true);

/* ==================== 白板流程 ==================== */
async function startWhiteboardFlow(forceChoose = false) {
  hideAllPanels();currentMode='normal';
  let wbPath=await window.orbAPI.getWhiteboardApp();
  if(forceChoose||!wbPath){wbPath=await window.orbAPI.chooseWhiteboardApp();if(!wbPath)return;}
  const launchRes=await window.orbAPI.launchWhiteboardApp();
  if(launchRes?.needChoose){
    const picked=await window.orbAPI.chooseWhiteboardApp();if(!picked)return;
    const retry=await window.orbAPI.launchWhiteboardApp();
    if(!retry.ok){alert('启动白板程序失败：'+(retry.error||'未知错误'));return;}
  }else if(launchRes&&!launchRes.ok){alert('启动白板程序失败：'+(launchRes.error||'未知错误'));return;}
  whiteboardToast.querySelector('.wb-toast-text').textContent='请勾选“我同意条款”并点击“体验白板”';
  whiteboardToast.classList.remove('hidden');updateInteractiveShape();setIgnoreMouse(false);
}

function stopWhiteboardFlow(restorePassThrough = true) {
  wbCancelled = true;
  if (wbTimer) { clearTimeout(wbTimer); wbTimer = null; }
  whiteboardToast.classList.add('hidden');
  updateInteractiveShape();
  if (restorePassThrough && currentMode !== 'pen') {
    setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
  }
}

wbToastClose.addEventListener('click', (e) => {
  e.stopPropagation();
  stopWhiteboardFlow(true);
});

/* ==================== 摄像头 ==================== */
function openCameraChoice() {
  hideAllPanels();
  currentMode = 'normal';
  cameraChoice.classList.remove('hidden');
  setIgnoreMouse(false);
  refreshDocCameraStatus();
  updateInteractiveShape();
}

document.getElementById('close-camera-choice').addEventListener('click', () => {
  cameraChoice.classList.add('hidden');
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
});

async function refreshDocCameraStatus() {
  const path = await window.orbAPI.getDocumentCamera();
  const el = document.getElementById('doc-camera-status');
  if (!el) return;
  if (path) el.textContent = `当前：${path.split(/[\\/]/).pop()}`;
  else el.textContent = '尚未选择 exe';
}

async function enumerateVideoDevices() {
  try {
    if(!navigator.mediaDevices?.enumerateDevices)return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'videoinput');
  } catch { return []; }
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
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('当前环境不支持摄像头访问，请检查应用权限');
    stopCameraStream();
    const targetId = preferredId || selectedCameraId;
    let stream = null;
    if (targetId) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: targetId } }, audio: false });
      } catch { stream = null; }
    }
    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      } catch { stream = null; }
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
    await cameraVideo.play().catch(()=>{});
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
    updateInteractiveShape();
  } catch (err) {
    alert('无法打开前置摄像头：' + (err && err.message ? err.message : err));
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
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

document.getElementById('btn-front-camera').addEventListener('click', async () => {
  cameraChoice.classList.add('hidden');
  await openFrontCamera();
});

document.getElementById('close-camera-preview').addEventListener('click', closeFrontCamera);

cameraDeviceSelect.addEventListener('change', async (e) => {
  if (!e.target.value) return;
  selectedCameraId = e.target.value;
  localStorage.setItem('orb-camera-id', selectedCameraId);
  await openFrontCamera(selectedCameraId);
});

cameraMirror.addEventListener('change', () => {
  cameraVideo.classList.toggle('no-mirror', !cameraMirror.checked);
  drawCameraOverlay();
});

const btnDocCamera = document.getElementById('btn-doc-camera');
let docLongPressTimer = null, docLongPressed = false, docSuppressClick = false;
btnDocCamera.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  docLongPressed = false;
  clearTimeout(docLongPressTimer);
  docLongPressTimer = setTimeout(async () => {
    docLongPressed = true;docSuppressClick = true;
    try {
      const exePath = await window.orbAPI.chooseDocumentCamera();
      if (exePath) {
        const launched = await window.orbAPI.launchDocumentCamera();
        if (!launched?.ok) alert('启动展台程序失败：' + (launched?.error || '未知错误'));
        else { cameraChoice.classList.add('hidden'); updateInteractiveShape(); }
      }
    } catch (err) { alert('选择或启动视频展台失败：' + (err?.message || err)); }
  }, 650);
});
btnDocCamera.addEventListener('pointerup', async () => {
  clearTimeout(docLongPressTimer);
  if(docLongPressed||docSuppressClick){docLongPressed=false;docSuppressClick=false;return;}
  try{
  const res=await window.orbAPI.launchDocumentCamera();
  if(res?.needChoose){
    const exePath = await window.orbAPI.chooseDocumentCamera();
    if (exePath) {
      const launched = await window.orbAPI.launchDocumentCamera();
      if (!launched?.ok) alert('启动展台程序失败：' + (launched?.error || '未知错误'));
      else { cameraChoice.classList.add('hidden'); updateInteractiveShape(); }
    }
  } else {
    cameraChoice.classList.add('hidden');
    updateInteractiveShape();
    if(!res?.ok)alert('启动展台程序失败：'+(res?.error||'未知错误'));
  }
  }catch(err){alert('打开视频展台失败：'+(err?.message||err));}
});
btnDocCamera.addEventListener('pointercancel',()=>{clearTimeout(docLongPressTimer);docLongPressed=false;});
btnDocCamera.addEventListener('pointerleave',()=>clearTimeout(docLongPressTimer));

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
  aiPickBanner.classList.add('hidden');
  aiPickBanner.textContent = '';
  if (aiStatusText) aiStatusText.textContent = '点击“AI选人”自动识别人像并抽取一人';
  drawCameraOverlay();
}

function mapVideoBoxToOverlay(box) {
  const vw = cameraVideo.videoWidth, vh = cameraVideo.videoHeight;
  const rw = cameraOverlay.width, rh = cameraOverlay.height;
  if (!vw || !vh || !rw || !rh) return null;
  const scale = Math.max(rw / vw, rh / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (rw - dw) / 2, oy = (rh - dh) / 2;
  let x = ox + box.x * scale, y = oy + box.y * scale, w = box.w * scale, h = box.h * scale;
  if (cameraMirror.checked) x = rw - (x + w);
  return { x, y, w, h };
}

function drawCameraOverlay() {
  if (!cameraOverlay) return;
  const octx = cameraOverlay.getContext('2d');
  octx.clearRect(0, 0, cameraOverlay.width, cameraOverlay.height);
  if (!lastDetectedFaces.length) return;

  lastDetectedFaces.forEach((f, idx) => {
    const m = mapVideoBoxToOverlay(f);
    if (!m) return;
    const isPicked = idx === pickedFaceIndex;
    octx.save();
    octx.lineWidth = isPicked ? 3.5 : 2;
    octx.strokeStyle = isPicked ? '#22c55e' : '#38bdf8';
    octx.fillStyle = isPicked ? 'rgba(34,197,94,0.16)' : 'rgba(56,189,248,0.10)';
    const pad = isPicked ? 4 : 0;
    const x = m.x - pad, y = m.y - pad, w = m.w + pad * 2, h = m.h + pad * 2;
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
  const vw = cameraVideo.videoWidth, vh = cameraVideo.videoHeight;
  if (!vw || !vh) return [];
  const sw = 160, sh = Math.max(60, Math.round(sw * vh / vw));
  const off = document.createElement('canvas');
  off.width = sw; off.height = sh;
  const octx = off.getContext('2d', { willReadFrequently: true });
  octx.drawImage(cameraVideo, 0, 0, sw, sh);
  const data = octx.getImageData(0, 0, sw, sh).data;
  const total = sw * sh;
  const mask = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    if (r > 55 && g > 30 && b > 15 && r > g && r > b &&
        cb >= 77 && cb <= 135 && cr >= 133 && cr <= 180) {
      mask[i] = 1;
    }
  }

  const visited = new Uint8Array(total);
  const comps = [];
  const stack = [];

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const idx = y * sw + x;
      if (!mask[idx] || visited[idx]) continue;
      let minX = x, minY = y, maxX = x, maxY = y, area = 0;
      stack.length = 0; stack.push(idx); visited[idx] = 1;
      while (stack.length) {
        const cur = stack.pop();
        const cy = Math.floor(cur / sw), cx = cur % sw;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= sw || ny >= sh) continue;
            const ni = ny * sw + nx;
            if (mask[ni] && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
          }
        }
      }
      comps.push({ minX, minY, maxX, maxY, area });
    }
  }

  const scaleX = vw / sw, scaleY = vh / sh;
  const candidates = [];
  for (const c of comps) {
    const w = c.maxX - c.minX + 1, h = c.maxY - c.minY + 1;
    const aspect = w / h;
    if (c.area < total * 0.01 || w < 12 || h < 14) continue;
    if (aspect < 0.45 || aspect > 1.8) continue;
    if (c.area / (w * h) < 0.25) continue;
    const padX = w * 0.15, padY = h * 0.2;
    const x = Math.max(0, (c.minX - padX) * scaleX);
    const y = Math.max(0, (c.minY - padY) * scaleY);
    const bw = Math.min(vw - x, (w + padX * 2) * scaleX);
    const bh = Math.min(vh - y, (h + padY * 2) * scaleY);
    candidates.push({ x, y, w: bw, h: bh, score: c.area });
  }

  candidates.sort((a, b) => b.score - a.score);
  const merged = [];
  for (const cand of candidates) {
    const overlap = merged.some(m => {
      const ix1 = Math.max(m.x, cand.x), iy1 = Math.max(m.y, cand.y);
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
      x: d.box.x, y: d.box.y,
      w: d.box.width, h: d.box.height,
      score: d.score
    }));
  } catch { return null; }
}

function captureVideoFrameBase64() {
  const vw = cameraVideo.videoWidth, vh = cameraVideo.videoHeight;
  if (!vw || !vh) return null;
  const maxW = 640;
  const scale = Math.min(1, maxW / vw);
  const c = document.createElement('canvas');
  c.width = Math.round(vw * scale);
  c.height = Math.round(vh * scale);
  c.getContext('2d').drawImage(cameraVideo, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.78);
}

async function tryCloudAiPick() {
  const cfg = JSON.parse(localStorage.getItem('orb-ai-config') || '{}');
  if (!cfg.endpoint || !cfg.apiKey) return null;
  const imageBase64 = captureVideoFrameBase64();
  if (!imageBase64) return null;
  aiStatusText.textContent = '正在请求多模态 AI 识别画面中的人…';
  const res = await window.orbAPI.aiVisionPick({
    endpoint: cfg.endpoint, apiKey: cfg.apiKey, model: cfg.model, imageBase64
  });
  if (!res || !res.ok || !res.data) return null;
  const box = res.data.box;
  if (!box) return null;
  const vw = cameraVideo.videoWidth, vh = cameraVideo.videoHeight;
  return {
    faces: [{
      x: Number(box.x) * vw, y: Number(box.y) * vh,
      w: Number(box.w) * vw, h: Number(box.h) * vh, score: 1
    }],
    pickedIndex: 0,
    count: Number(res.data.count) || 1,
    desc: res.data.desc || ''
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
      aiPickBanner.classList.remove('hidden');
      aiPickBanner.textContent = `AI 选中：${cloud.desc || '画面中的人'}`;
      aiStatusText.textContent = '已通过云端 AI 选中';
      drawCameraOverlay();
      return;
    }

    let faces = await detectFacesWithFaceApi();
    if (!faces || !faces.length) faces = detectFacesLocalBySkin();
    lastDetectedFaces = faces;

    if (!faces.length) {
      pickedFaceIndex = -1;
      aiPickBanner.classList.remove('hidden');
      aiPickBanner.textContent = '未检测到人像，请调整位置后重试';
      aiStatusText.textContent = '未检测到人像';
      drawCameraOverlay();
      return;
    }

    const picked = Math.floor(Math.random() * faces.length);
    pickedFaceIndex = picked;
    aiPickBanner.classList.remove('hidden');
    aiPickBanner.textContent = `AI 选中：画面第 ${picked + 1} 人（共 ${faces.length} 人）`;
    aiStatusText.textContent = `已检测到 ${faces.length} 人，选中第 ${picked + 1} 人`;
    drawCameraOverlay();
  } catch (err) {
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.textContent = '🤖 AI选人';
  }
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
  updateInteractiveShape();
}
function closeAiConfig() {
  aiConfigModal.classList.add('hidden');
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

document.getElementById('open-ai-config').addEventListener('click', openAiConfig);
document.getElementById('close-ai-config').addEventListener('click', closeAiConfig);
document.getElementById('save-ai-config').addEventListener('click', () => {
  localStorage.setItem('orb-ai-config', JSON.stringify({
    endpoint: document.getElementById('ai-endpoint').value.trim(),
    model: document.getElementById('ai-model').value.trim(),
    apiKey: document.getElementById('ai-apikey').value.trim()
  }));
  closeAiConfig();
});
document.getElementById('clear-ai-config').addEventListener('click', () => {
  localStorage.removeItem('orb-ai-config');
  document.getElementById('ai-endpoint').value = '';
  document.getElementById('ai-model').value = '';
  document.getElementById('ai-apikey').value = '';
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
  updateInteractiveShape();
}

function hideAllPanels() {
  scorePanel.classList.add('hidden');
  randomPanel.classList.add('hidden');
  penToolbar.classList.add('hidden');
  scoreModal.classList.add('hidden');
  manageModal.classList.add('hidden');
  historyModal.classList.add('hidden');
  confirmClearModal.classList.add('hidden');
  cameraChoice.classList.add('hidden');
  aiConfigModal.classList.add('hidden');
  updateInteractiveShape();
}

function enterPenMode() {
  closeFrontCamera();
  penToolbar.classList.remove('hidden');
  canvas.classList.add('active');
  updateInteractiveShape();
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
  lassoDrawing = false;
  transformMode = null;
  transformStart = null;
  pointerPos = null;
  tempEraserActive = false;
  activePointerId = null;
}

function setPenTool(tool) {
  penTool = tool;
  penToolbar.querySelectorAll('[data-pen]').forEach((b) => {
    b.classList.toggle('active', b.dataset.pen === tool);
  });
  if (tool === 'pen' || tool === 'eraser') {
    selectedIds.clear();
    lassoPath = [];
    marquee = null;
  }
  canvas.classList.toggle('select-mode', isSelectionTool());
  renderCanvas();
}

penToolbar.querySelectorAll('[data-pen]').forEach((btn) => {
  btn.addEventListener('click', () => setPenTool(btn.dataset.pen));
});

/* ==================== 颜色、粗细 ==================== */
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
  if (currentMode === 'pen') renderCanvas();
});

document.getElementById('undo-btn').addEventListener('click', undo);
document.getElementById('clear-btn').addEventListener('click', clearAll);
document.getElementById('delete-selected-btn').addEventListener('click', deleteSelected);
document.getElementById('exit-pen').addEventListener('click', () => switchMode('normal'));

window.addEventListener('keydown', (e) => {
  if (currentMode !== 'pen') return;
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedIds.size) {
      e.preventDefault();
      deleteSelected();
    }
  }
});

/* ==================== 积分与名单 ==================== */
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
  syncScoreModeButton();
  refreshLeaderboardIfVisible();
}

function syncScoreModeButton() {
  const btn=document.getElementById('score-mode-toggle');
  if(btn) btn.textContent=scoreMode==='individual'?'个人制':'小组制';
  const rosterBtn=document.getElementById('manage-roster-btn');
  if(rosterBtn){rosterBtn.textContent=scoreMode==='individual'?'名单':'小组名单';rosterBtn.title=scoreMode==='individual'?'管理学生名单':'管理小组名单';}
}

function renderStudentList(keyword = '') {
  const listEl = document.getElementById('student-list');
  const kw = keyword.trim().toLowerCase();
  if(scoreMode==='group'){
    const filtered = groups.filter(g => {
      if (!kw) return true;
      if (g.name.toLowerCase().includes(kw)) return true;
      const mems = Array.isArray(g.members) ? g.members : [];
      return mems.some(m =>
        String(m.name || '').toLowerCase().includes(kw) ||
        String(m.id || '').toLowerCase().includes(kw)
      );
    });
    listEl.innerHTML = filtered.map(g => {
      const mems = Array.isArray(g.members) ? g.members : [];
      const memberText = mems.length
        ? mems.map(m => m.name || m.id).join('、')
        : '（暂无成员）';
      return `
      <div class="student-row" data-group-id="${g.id}" data-name="${g.name}">
        <div class="avatar group-avatar">组</div>
        <div class="stu-info">
          <div class="stu-name">${g.name}</div>
          <div class="stu-id group-members">${memberText}</div>
        </div>
        <div class="stu-score">本周 ${formatScore(g.todayScore)}<br>累计 ${formatScore(g.totalScore)}</div>
      </div>`;
    }).join('');
    listEl.querySelectorAll('.student-row').forEach(row =>
      row.addEventListener('click', () => openGroupScoreModal(row.dataset.groupId, row.dataset.name))
    );
    return;
  }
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
    row.addEventListener('click', () => openScoreModal(row.dataset.id, row.dataset.name));
  });
}

function openScoreModal(id, name) {
  modalTargetKind='student';
  modalTargetId = id;
  document.getElementById('modal-student-name').textContent = name;
  document.getElementById('modal-student-id').textContent = `学号：${id}`;
  const stu = students.find(s => String(s.id) === String(id));
  const today = Number(stu?.todayScore || 0);
  const total = Number(stu?.totalScore || 0);
  const scoreEl = document.getElementById('modal-student-score');
  if (scoreEl) scoreEl.textContent = `当前：本周 ${formatScore(today)} / 累计 ${formatScore(total)}`;
  document.getElementById('custom-delta').value = '';
  scoreModal.classList.remove('hidden');
  setIgnoreMouse(false);
  updateInteractiveShape();
}

function openGroupScoreModal(id,name){
  modalTargetKind='group';modalTargetId=id;
  document.getElementById('modal-student-name').textContent=name;
  const g0=groups.find(x=>x.id===id);
  const mems=Array.isArray(g0?.members)?g0.members:[];
  document.getElementById('modal-student-id').textContent=mems.length?('成员：'+mems.map(m=>m.name||m.id).join('、')):'小组积分（暂无成员）';
  const g=groups.find(x=>x.id===id);
  document.getElementById('modal-student-score').textContent=`当前：本周 ${formatScore(g?.todayScore)} / 累计 ${formatScore(g?.totalScore)}`;
  document.getElementById('custom-delta').value='';
  scoreModal.classList.remove('hidden');setIgnoreMouse(false);updateInteractiveShape();
}

function closeScoreModal() {
  scoreModal.classList.add('hidden');
  modalTargetId = null; modalTargetKind='student';
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
}

async function applyScore(delta) {
  const d = Number(delta);
  if (!modalTargetId || !Number.isFinite(d) || d === 0) return;
  if(modalTargetKind==='group'){
    const g=groups.find(x=>String(x.id)===String(modalTargetId));
    if(g){g.todayScore=Number(g.todayScore||0)+d;g.totalScore=Number(g.totalScore||0)+d;}
    localStorage.setItem('orb-score-groups',JSON.stringify(groups));
  }else{
    try {
      const updated=await window.orbAPI.addScore({id:modalTargetId,delta:d});
      if(Array.isArray(updated)&&updated.length)students=updated;
      else {const stu=students.find(x=>String(x.id)===String(modalTargetId));if(stu){stu.todayScore=Number(stu.todayScore||0)+d;stu.totalScore=Number(stu.totalScore||0)+d;}}
    }catch(err){console.error(err);}
  }
  const changedId = modalTargetId;
  const changedKind = modalTargetKind;
  closeScoreModal();
  renderStudentList(document.getElementById('search-input').value);
  animateScoreChange(changedId, changedKind, d);
  refreshLeaderboardIfVisible();
}

function animateScoreChange(id, kind, delta) {
  const selector = kind === 'group'
    ? `.student-row[data-group-id="${CSS.escape(String(id))}"]`
    : `.student-row[data-id="${CSS.escape(String(id))}"]`;
  const row = document.querySelector(`#student-list ${selector}`);
  if (!row) return;

  row.querySelector('.score-change-fx')?.remove();
  row.classList.remove('score-added-flash', 'score-deducted-flash');
  void row.offsetWidth;

  const positive = delta > 0;
  row.classList.add(positive ? 'score-added-flash' : 'score-deducted-flash');
  const fx = document.createElement('span');
  fx.className = `score-change-fx ${positive ? 'score-change-positive' : 'score-change-negative'}`;
  fx.setAttribute('aria-live', 'polite');
  fx.textContent = `${positive ? '+' : '−'}${Math.abs(delta)} 分`;
  row.appendChild(fx);

  window.setTimeout(() => {
    row.classList.remove('score-added-flash', 'score-deducted-flash');
    fx.remove();
  }, 1150);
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
document.getElementById('score-mode-toggle').addEventListener('click',async()=>{
  const next=scoreMode==='individual'?'group':'individual';
  const name=next==='group'?'小组积分制':'个人积分制';
  if(!confirm(`切换为${name}将清空所有个人和小组的本周及累计积分，且无法恢复。是否继续？`))return;
  students=students.map(x=>({...x,todayScore:0,totalScore:0}));
  groups=groups.map(x=>({...x,todayScore:0,totalScore:0}));
  await window.orbAPI.saveStudents(students);
  localStorage.setItem('orb-score-groups',JSON.stringify(groups));
  scoreMode=next;localStorage.setItem('orb-score-mode',scoreMode);
  syncScoreModeButton();renderStudentList(document.getElementById('search-input').value);refreshLeaderboardIfVisible();
});
document.getElementById('close-score').addEventListener('click', () => switchMode('normal'));

document.getElementById('manage-roster-btn').addEventListener('click', () => {
  const groupMode = scoreMode === 'group';
  document.getElementById('manage-modal-title').textContent = groupMode ? '小组名单管理' : '学生名单管理';
  document.getElementById('manage-modal-sub').textContent = groupMode
    ? '每行一组：组名:成员1,成员2,成员3（写姓名或学号，自动匹配个人制名单；也可只写组名）'
    : '每行一个：学号,姓名';
  document.getElementById('bulk-text').placeholder = groupMode
    ? '第一组:张三,李四,王五\n第二组:赵六,钱七\n第三组'
    : '20250101,王小明\n20250102,李小红';
  document.getElementById('bulk-text').value = groupMode
    ? groups.map(g => {
        const mems = Array.isArray(g.members) ? g.members : [];
        const names = mems.map(m => m.name || m.id).join(',');
        return names ? `${g.name}:${names}` : g.name;
      }).join('\n')
    : students.map(s => `${s.id},${s.name}`).join('\n');
  document.getElementById('apply-bulk').textContent = groupMode ? '保存小组名单' : '应用批量名单';
  document.getElementById('export-json').textContent = groupMode ? '导出小组JSON' : '导出JSON';
  manageModal.classList.remove('hidden');
  setIgnoreMouse(false);
  updateInteractiveShape();
});

document.getElementById('close-manage').addEventListener('click', () => {
  manageModal.classList.add('hidden');
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
});
document.getElementById('apply-bulk').addEventListener('click', () => {
  const lines = document.getElementById('bulk-text').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (scoreMode === 'group') {
    if (!lines.length) { alert('至少保留一个小组。'); return; }
    const usedIds = new Set();
    const nameToStudent = new Map();
    const idToStudent = new Map();
    for (const s of students) {
      if (s.name) nameToStudent.set(String(s.name).trim().toLowerCase(), s);
      if (s.id) idToStudent.set(String(s.id).trim().toLowerCase(), s);
    }
    const resolveMember = (token) => {
      const t = String(token || '').trim();
      if (!t) return null;
      const byId = idToStudent.get(t.toLowerCase());
      if (byId) return { id: String(byId.id), name: String(byId.name || t) };
      const byName = nameToStudent.get(t.toLowerCase());
      if (byName) return { id: String(byName.id), name: String(byName.name || t) };
      return { id: '', name: t };
    };
    const nextGroups = lines.map((line, index) => {
      let groupName = line;
      let memberPart = '';
      const colonIdx = Math.max(line.indexOf(':'), line.indexOf('：'));
      if (colonIdx >= 0) {
        groupName = line.slice(0, colonIdx).trim();
        memberPart = line.slice(colonIdx + 1).trim();
      }
      const commaParts = groupName.split(/[,，\t]/).map(x => x.trim()).filter(Boolean);
      let explicitId = '';
      let name = groupName;
      if (commaParts.length > 1 && !memberPart) {
        explicitId = commaParts[0];
        name = commaParts.slice(1).join('，');
      } else if (commaParts.length > 1 && memberPart) {
        explicitId = commaParts[0];
        name = commaParts.slice(1).join('，');
      } else {
        name = groupName;
      }
      if (!name) return null;
      const prev = (explicitId && groups.find(g => String(g.id) === explicitId))
        || groups.find(g => g.name === name)
        || groups[index]
        || null;
      const id = explicitId || String(prev?.id || `group-${Date.now()}-${index}`);
      if (usedIds.has(id)) return null;
      usedIds.add(id);
      const memberTokens = memberPart
        ? memberPart.split(/[,，、;；\t]+/).map(x => x.trim()).filter(Boolean)
        : [];
      const members = memberTokens.map(resolveMember).filter(Boolean);
      const finalMembers = members.length
        ? members
        : (Array.isArray(prev?.members) ? prev.members : []);
      return {
        id,
        name,
        members: finalMembers,
        todayScore: Number(prev?.todayScore || 0),
        totalScore: Number(prev?.totalScore || 0)
      };
    }).filter(Boolean);
    if (!nextGroups.length) { alert('没有识别到有效的小组名称，请检查名单格式。'); return; }
    groups = nextGroups;
    localStorage.setItem('orb-score-groups', JSON.stringify(groups));
    renderStudentList(document.getElementById('search-input').value);
    refreshLeaderboardIfVisible();
    manageModal.classList.add('hidden');
    updateInteractiveShape();
    return;
  }
  const oldMap = new Map(students.map(s => [String(s.id), s]));
  const next = [];
  for (const line of lines) {
    const parts = line.split(/[,，\t]/).map(x => x.trim());
    if (parts.length < 2) continue;
    const [id, name] = parts;
    const prev = oldMap.get(id);
    next.push({ id, name, todayScore: prev ? Number(prev.todayScore || 0) : 0, totalScore: prev ? Number(prev.totalScore || 0) : 0 });
  }
  if (next.length) {
    students = next;
    window.orbAPI.saveStudents(students).then(() => {
      renderStudentList(); refreshLeaderboardIfVisible(); manageModal.classList.add('hidden'); updateInteractiveShape();
    });
  } else { alert('没有识别到有效的学生名单。'); }
});
document.getElementById('export-json').addEventListener('click', () => {
  const groupMode = scoreMode === 'group';
  const blob = new Blob([JSON.stringify(groupMode ? groups : students, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = groupMode ? 'groups.json' : 'students.json';
  a.click();
});
document.getElementById('import-json-btn').addEventListener('click', () => document.getElementById('import-json-file').click());
document.getElementById('import-json-file').addEventListener('change', e => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const arr = JSON.parse(reader.result);
      if (Array.isArray(arr) && arr.length) {
        if (scoreMode === 'group') {
          groups = arr.map((g, i) => ({ id: String(g.id || `group-import-${i}`), name: String(g.name || `第${i + 1}组`), members: Array.isArray(g.members) ? g.members.map(m => ({ id: String(m.id || ''), name: String(m.name || '') })) : [], todayScore: Number(g.todayScore || 0), totalScore: Number(g.totalScore || 0) }));
          localStorage.setItem('orb-score-groups', JSON.stringify(groups));
        } else {
          students = arr.map(s => ({ id: String(s.id || ''), name: String(s.name || ''), todayScore: Number(s.todayScore || 0), totalScore: Number(s.totalScore || 0) }));
          await window.orbAPI.saveStudents(students);
        }
        renderStudentList(); refreshLeaderboardIfVisible(); manageModal.classList.add('hidden'); updateInteractiveShape();
      }
    } catch {}
  };
  reader.readAsText(file, 'utf-8');
});

document.getElementById('history-btn').addEventListener('click', async () => {
  historyModal.classList.remove('hidden');
  setIgnoreMouse(false);
  updateInteractiveShape();
  await renderHistoryList();
});
document.getElementById('close-history').addEventListener('click', () => {
  historyModal.classList.add('hidden');
  updateInteractiveShape();
  if (currentMode !== 'pen') setIgnoreMouse(!isPointInteractive(lastMouseX, lastMouseY));
});

async function renderHistoryList() {
  const listEl = document.getElementById('history-list');
  listEl.innerHTML = '<div class="history-empty">加载中…</div>';
  const history = await window.orbAPI.loadHistory();
  if (!Array.isArray(history) || !history.length) {
    listEl.innerHTML = '<div class="history-empty">暂无历史记录</div>';
    return;
  }
  listEl.innerHTML = history.map(item => {
    const rows = (item.students || []).map(s =>
      `<div>${s.name}（${s.id}）：本周 ${formatScore(s.todayScore)} / 累计 ${formatScore(s.totalScore)}</div>`
    ).join('');
    return `
      <div class="history-item">
        <div class="history-item-title">${item.label || ''}</div>
        <div class="history-item-list">${rows}</div>
      </div>`;
  }).join('');
}

document.getElementById('clear-history-btn').addEventListener('click', () => {
  confirmClearModal.classList.remove('hidden');
  setIgnoreMouse(false);
  updateInteractiveShape();
});
document.getElementById('cancel-clear-history').addEventListener('click', () => {
  confirmClearModal.classList.add('hidden');
  updateInteractiveShape();
});
document.getElementById('ok-clear-history').addEventListener('click', async () => {
  await window.orbAPI.clearHistory();
  confirmClearModal.classList.add('hidden');
  updateInteractiveShape();
  await renderHistoryList();
});

/* ==================== 排行榜 ==================== */
function sortedByScore() {
  return [...(scoreMode==='group'?groups:students)].sort((a, b) => {
    const diffTotal = Number(b.totalScore || 0) - Number(a.totalScore || 0);
    if (diffTotal !== 0) return diffTotal;
    return Number(b.todayScore || 0) - Number(a.todayScore || 0);
  });
}

function renderLeaderboardContent() {
  if (!lbMode) return;
  const sorted = sortedByScore();
  const list = lbMode === 'all' ? sorted : sorted.slice(0, 3);
  lbTitle.textContent = scoreMode === 'group' ? (lbMode === 'all' ? '小组积分排行榜' : '小组积分前三名') : (lbMode === 'all' ? '全班积分排行榜' : '积分前三名');
  lbList.innerHTML = list.map((s, idx) => {
    const rank = idx + 1;
    const rankClass = rank === 1 ? 'top1' : (rank === 2 ? 'top2' : (rank === 3 ? 'top3' : ''));
    return `
      <div class="lb-row ${rankClass}">
        <span class="lb-rank">${rank}</span>
        <span class="lb-name">${s.name}</span>
        <span class="lb-score">${Number(s.totalScore || 0)}</span>
      </div>`;
  }).join('') || '<div class="lb-row">暂无学生</div>';
}

function showLeaderboard(mode) {
  lbMode = mode;
  leaderboardWidget.classList.toggle('all-mode', mode === 'all');
  renderLeaderboardContent();
  leaderboardWidget.classList.remove('hidden');
  updateInteractiveShape();
}

function hideLeaderboard() {
  lbMode = null;
  leaderboardWidget.classList.add('hidden');
  updateInteractiveShape();
}

function refreshLeaderboardIfVisible() {
  if (lbMode) renderLeaderboardContent();
}

function checkNoonLeaderboardWindow() {
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const isNoon = mins >= (11 * 60 + 30) && mins < (12 * 60);
  if (isNoon) {
    // 进入午间窗口：只弹出一次全榜，同样停留 3~7 秒后自动消失（与前三名一致）
    if (lbMode !== 'all' && !lbNoonShownToday) {
      lbNoonShownToday = true;
      if (lbHideTimer) { clearTimeout(lbHideTimer); lbHideTimer = null; }
      showLeaderboard('all');
      const duration = 3000 + Math.random() * 4000;
      lbHideTimer = setTimeout(() => {
        if (lbMode === 'all') hideLeaderboard();
      }, duration);
    }
  } else {
    // 离开午间窗口：重置标记，并立即收起残留的全榜
    lbNoonShownToday = false;
    if (lbMode === 'all') {
      if (lbHideTimer) { clearTimeout(lbHideTimer); lbHideTimer = null; }
      hideLeaderboard();
    }
  }
}

function scheduleRandomTop3() {
  if (lbRandomTimer) clearTimeout(lbRandomTimer);
  // 40~50 分钟随机间隔
  const wait = 40 * 60 * 1000 + Math.random() * 10 * 60 * 1000;
  lbRandomTimer = setTimeout(() => {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    const isNoon = mins >= (11 * 60 + 30) && mins < (12 * 60);
    if (isNoon) { scheduleRandomTop3(); return; }
    showLeaderboard('top3');
    const duration = 3000 + Math.random() * 4000;
    lbHideTimer = setTimeout(() => {
      if (lbMode === 'top3') hideLeaderboard();
      scheduleRandomTop3();
    }, duration);
  }, wait);
}

setInterval(checkNoonLeaderboardWindow, 10000);
checkNoonLeaderboardWindow();
scheduleRandomTop3();

/* ==================== 随机选人 ==================== */
document.getElementById('close-random').addEventListener('click', () => switchMode('normal'));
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

window.orbAPI.onDailySettled(async () => {
  await loadStudents();
  if (currentMode === 'score') renderStudentList();
});

loadStudents();
updateInteractiveShape();