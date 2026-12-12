// 网页版防报错补丁
if (!window.orbAPI) {
  window.orbAPI = {
    setIgnoreMouseEvents: () => {},
    dragWindow: () => {},
    setPenMode: () => {},
    loadStudents: async () => [{ id: '001', name: '测试学生', todayScore: 0, totalScore: 0 }],
    saveStudents: async () => {},
    addScore: async () => window.orbAPI.loadStudents(),
    onDailySettled: () => {}
  };
}
let currentMode = 'normal';
let penTool = 'pen';
let drawing = false;
let lastPoint = null;
let students = [];
let dragState = null;
let isMenuOpen = false;

// 悬浮球初始位置（右下角）
let orbX = window.innerWidth - 88;
let orbY = window.innerHeight - 88;

const orb = document.getElementById('orb');
const radialMenu = document.getElementById('radial-menu');
const radialItems = document.querySelectorAll('.radial-item');
const scorePanel = document.getElementById('score-panel');
const randomPanel = document.getElementById('random-panel');
const penToolbar = document.getElementById('pen-toolbar');
const canvas = document.getElementById('overlay-canvas');
const ctx = canvas.getContext('2d');

const radius = 90;
const angles = [-45, 45, 135, -135];

// 初始化位置
function updateOrbPosition() {
  orb.style.left = `${orbX}px`;
  orb.style.top = `${orbY}px`;
  radialMenu.style.left = `${orbX}px`;
  radialMenu.style.top = `${orbY}px`;
}
updateOrbPosition();

function fitCanvas() { canvas.width = window.innerWidth; canvas.height = window.innerHeight; }
fitCanvas();
window.addEventListener('resize', () => {
  fitCanvas();
  // 窗口大小改变时，确保悬浮球不出界
  orbX = Math.min(orbX, window.innerWidth - 74);
  orbY = Math.min(orbY, window.innerHeight - 74);
  updateOrbPosition();
});

// 鼠标穿透控制
function bindHoverPassThrough(el) {
  el.addEventListener('mouseenter', () => {
    if (currentMode === 'pen' || !el) return;
    window.orbAPI.setIgnoreMouseEvents(false);
  });
  el.addEventListener('mouseleave', () => {
    if (currentMode === 'pen') return;
    window.orbAPI.setIgnoreMouseEvents(true, { forward: true });
  });
}
[orb, radialMenu, scorePanel, randomPanel, penToolbar].forEach(bindHoverPassThrough);

// --- 悬浮球拖拽逻辑 ---
orb.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  dragState = { startX: e.screenX, startY: e.screenY, moved: false };
});

window.addEventListener('mousemove', (e) => {
  if (!dragState) return;
  const dx = e.screenX - dragState.startX;
  const dy = e.screenY - dragState.startY;
  
  // 移动超过 3 像素才算拖拽
  if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragState.moved = true;
  
  if (dragState.moved) {
    orbX += dx;
    orbY += dy;

    // 限制悬浮球不能拖出屏幕外 (64px球体 + 10px边距 = 74)
    orbX = Math.max(10, Math.min(window.innerWidth - 74, orbX));
    orbY = Math.max(10, Math.min(window.innerHeight - 74, orbY));

    updateOrbPosition();
    dragState.startX = e.screenX;
    dragState.startY = e.screenY;
  }
});

window.addEventListener('mouseup', () => {
  if (!dragState) return;
  if (!dragState.moved) toggleRadialMenu(); // 没移动就是点击，展开菜单
  dragState = null;
});

// --- 轮盘动画 ---
function toggleRadialMenu() {
  isMenuOpen = !isMenuOpen;
  if (isMenuOpen) {
    radialMenu.classList.remove('hidden');
    requestAnimationFrame(() => {
      radialMenu.classList.add('active');
      orb.style.transform = 'scale(0.8) rotate(45deg)';
      orb.style.background = '#ef4444';
      radialItems.forEach((item, index) => {
        const angle = angles[index] * (Math.PI / 180);
        const x = Math.cos(angle) * radius;
        const y = Math.sin(angle) * radius;
        item.style.transform = `translate(${x}px, ${y}px) scale(1)`;
      });
    });
  } else {
    radialMenu.classList.remove('active');
    orb.style.transform = 'scale(1) rotate(0deg)';
    orb.style.background = 'linear-gradient(135deg, #4f8cff, #2d5bd1)';
    radialItems.forEach((item) => { item.style.transform = `translate(0, 0) scale(0)`; });
    setTimeout(() => { if (!isMenuOpen) radialMenu.classList.add('hidden'); }, 300);
  }
}

radialItems.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    toggleRadialMenu();
    switchMode(mode);
  });
});

window.addEventListener('mousedown', (e) => {
  if (isMenuOpen && !radialMenu.contains(e.target) && e.target !== orb) toggleRadialMenu();
});

// --- 模式切换 ---
function switchMode(mode) {
  exitPenModeVisual();
  hideAllPanels();
  currentMode = mode;
  if (mode === 'pen') enterPenMode();
  else if (mode === 'score') { scorePanel.classList.remove('hidden'); renderStudentList(); }
  else if (mode === 'random') randomPanel.classList.remove('hidden');
}

function hideAllPanels() {
  scorePanel.classList.add('hidden');
  randomPanel.classList.add('hidden');
  penToolbar.classList.add('hidden');
}

// --- 画笔逻辑 ---
function enterPenMode() {
  penToolbar.classList.remove('hidden');
  canvas.classList.add('active');
  window.orbAPI.setPenMode(true);
  penTool = 'pen';
  setPenToolActive('pen');
}

function exitPenModeVisual() {
  canvas.classList.remove('active');
  penToolbar.classList.add('hidden');
  if (currentMode === 'pen') window.orbAPI.setPenMode(false);
  drawing = false;
  lastPoint = null;
}

penToolbar.querySelectorAll('[data-pen]').forEach((btn) => {
  btn.addEventListener('click', () => {
    penTool = btn.dataset.pen;
    setPenToolActive(penTool);
  });
});

function setPenToolActive(tool) {
  penToolbar.querySelectorAll('[data-pen]').forEach((b) => b.classList.toggle('active', b.dataset.pen === tool));
}
document.getElementById('exit-pen').addEventListener('click', () => switchMode('normal'));

canvas.addEventListener('mousedown', (e) => {
  if (currentMode !== 'pen') return;
  e.preventDefault();
  drawing = true;
  lastPoint = { x: e.clientX, y: e.clientY };
  applyBrushStyle(e.button === 2 ? 'eraser' : penTool);
});

canvas.addEventListener('mousemove', (e) => {
  if (!drawing || currentMode !== 'pen') return;
  const cur = { x: e.clientX, y: e.clientY };
  drawSegment(lastPoint, cur);
  lastPoint = cur;
});

canvas.addEventListener('mouseup', () => { drawing = false; lastPoint = null; applyBrushStyle(penTool); });
canvas.addEventListener('mouseleave', () => { drawing = false; lastPoint = null; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function applyBrushStyle(tool) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
    ctx.lineWidth = 28;
  } else {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = '#ff3b30';
    ctx.lineWidth = 4;
  }
}

function drawSegment(from, to) {
  if (!from || !to) return;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

// --- 积分管理 ---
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
  const filtered = students.filter((s) => s.name.toLowerCase().includes(kw) || s.id.includes(kw));
  listEl.innerHTML = filtered.map((s) => `
    <div class="student-row" data-id="${s.id}">
      <div class="avatar">${s.name.slice(0, 1)}</div>
      <div class="stu-info">
        <div class="stu-name">${s.name}</div>
        <div class="stu-id">${s.id}</div>
      </div>
      <div class="stu-score">今日 +${s.todayScore || 0} / 累计 ${s.totalScore || 0}</div>
    </div>`).join('');

  listEl.querySelectorAll('.student-row').forEach((row) => {
    row.addEventListener('click', async () => {
      const id = row.dataset.id;
      students = await window.orbAPI.addScore({ id, delta: 1 });
      renderStudentList(document.getElementById('search-input').value);
    });
  });
}

document.getElementById('search-input').addEventListener('input', (e) => renderStudentList(e.target.value));
document.getElementById('close-score').addEventListener('click', () => switchMode('normal'));

// --- 随机选人 ---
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

// 启动
loadStudents();