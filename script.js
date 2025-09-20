/*
  Monad Clip Snake
  - Classic Snake with image-based rendering
  - 10 levels, obstacles, speed scaling
  - Reward food after every 5 foods
  - Ethers.js on-chain high score (Monad testnet)
  - Privy login placeholder for Monad Clip ID
*/

// ------------------------------
// Config & Constants
// ------------------------------
const CONTRACT_ADDRESS = "0xa784C1c3BacAb4ccA18D10df3837077AFc54C5C8";
const ABI_PATH = "./abi/SnakeHighScoreABI.json"; // fetched at runtime

// Grid and sprite sizes
const CELL = 40;              // base grid cell size
const HEAD_SIZE = 40;         // head a little bigger
const BODY_SIZE = 35;         // body a little smaller
const FOOD_SIZE = 30;         // normal food smaller
const REWARD_SIZE = 45;       // reward larger

// Level config
// Variable foods-per-level:
// Levels 1-5: 6 foods
// Levels 6-8: 10 foods
// Levels 9-10: 15 foods
const REWARD_INTERVAL = 5; // every 5 normal foods, spawn reward next

// Speed increases every 2 rounds rather than every round.
// Pairs mapping: (1-2)->0.70, (3-4)->1.00, (5-6)->1.30, (7-8)->1.75, (9-10)->2.50
function getSpeedMultiplier(lv) {
  if (lv <= 2) return 0.70;
  if (lv <= 4) return 1.00;
  if (lv <= 6) return 1.30;
  if (lv <= 8) return 1.75;
  return 2.50;
}

// ------------------------------
// Privy integration helpers (Monad ID)
// ------------------------------
async function initPrivy() {
  try {
    if (!window.Privy) return false;
    if (privyClient) return true;
    privyClient = await window.Privy.init({ appId: 'cmfs5bsnt0085ky0dfx63bkfn' });
    return !!privyClient;
  } catch (e) {
    console.warn('initPrivy error', e);
    privyClient = null;
    return false;
  }
}

async function privyLogin() {
  const ok = await initPrivy();
  if (!ok) throw new Error('Privy not initialized');
  return await privyClient.login?.({});
}

async function privyLogout() {
  if (!privyClient) return;
  try { await privyClient.logout?.(); } catch (e) { console.warn('logout failed', e); }
}

async function privyGetUser() {
  if (!privyClient) return null;
  try { return await privyClient.getUser?.(); } catch { return null; }
}

async function privyIsLoggedIn() {
  const user = await privyGetUser();
  return !!user;
}

async function privySaveData(key, value) {
  const user = await privyGetUser();
  const uid = user?.id || 'guest';
  try {
    // If Privy exposes a storage API
    if (privyClient?.storage?.set) {
      await privyClient.storage.set(key, value);
      return true;
    }
  } catch (e) {
    console.warn('Privy storage.set failed, falling back', e);
  }
  try {
    localStorage.setItem(`privy:${uid}:${key}`, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn('localStorage set failed', e);
    return false;
  }
}

async function privyGetData(key) {
  const user = await privyGetUser();
  const uid = user?.id || 'guest';
  try {
    if (privyClient?.storage?.get) {
      return await privyClient.storage.get(key);
    }
  } catch (e) {
    console.warn('Privy storage.get failed, falling back', e);
  }
  try {
    const v = localStorage.getItem(`privy:${uid}:${key}`);
    return v ? JSON.parse(v) : null;
  } catch (e) {
    console.warn('localStorage get failed', e);
    return null;
  }
}

function exposeMonadIDHelpers() {
  window.MonadID = {
    checkIntegration: () => !!window.Privy,
    init: initPrivy,
    login: privyLogin,
    logout: privyLogout,
    isLoggedIn: privyIsLoggedIn,
    getUser: privyGetUser,
    saveData: privySaveData,
    getData: privyGetData,
  };
  console.info('MonadID helpers available on window.MonadID');
}

// Backgrounds per level
const LEVEL_BACKGROUNDS = [
  "linear-gradient(135deg,#f6d365,#fda085)",
  "linear-gradient(135deg,#a18cd1,#fbc2eb)",
  "linear-gradient(135deg,#f093fb,#f5576c)",
  "linear-gradient(135deg,#5ee7df,#b490ca)",
  "linear-gradient(135deg,#96e6a1,#d4fc79)",
  "linear-gradient(135deg,#84fab0,#8fd3f4)",
  "linear-gradient(135deg,#fccb90,#d57eeb)",
  "linear-gradient(135deg,#cfd9df,#e2ebf0)",
  "linear-gradient(135deg,#fdfbfb,#ebedee)",
  "linear-gradient(135deg,#fad0c4,#ffd1ff)"
];

// Asset paths (user will replace with real images)
const ASSETS = {
  head_up: "./assets/head_up.png",
  head_down: "./assets/head_down.png",
  head_left: "./assets/head_left.png",
  head_right: "./assets/head_right.png",
  body: "./assets/body.png",
  food: "./assets/food.png",
  reward: "./assets/reward.png",
};

// Globals
let canvas, ctx;
let width, height, cols, rows;
let gameInterval = null;
let baseTickMs = 160; // base tick (lower = faster)

// Game state
let snake = []; // array of {x, y}
let dir = { x: 1, y: 0 };
let nextDir = { x: 1, y: 0 };
let food = null; // {x, y, reward: boolean}
let score = 0;
let highScore = 0; // from chain or local
let level = 1;
let foodsEatenThisLevel = 0;
let normalFoodsSinceReward = 0;
let walls = []; // array of {x,y} occupied by obstacles
let playing = false;
let paused = false;
let loggedIn = false;
let provider = null; // ethers BrowserProvider
let signer = null;
let contract = null;
let abi = null;
let privyClient = null; // Privy SDK client

// Image objects and fallback flags
const images = {};
const imageLoaded = {};

function loadImage(key, src) {
  const img = new Image();
  img.src = src;
  imageLoaded[key] = false;
  img.onload = () => { imageLoaded[key] = true; };
  img.onerror = () => { imageLoaded[key] = false; };
  images[key] = img;
}

function loadAllImages() {
  loadImage('head_up', ASSETS.head_up);
  loadImage('head_down', ASSETS.head_down);
  loadImage('head_left', ASSETS.head_left);
  loadImage('head_right', ASSETS.head_right);
  loadImage('body', ASSETS.body);
  loadImage('food', ASSETS.food);
  loadImage('reward', ASSETS.reward);
}

// ------------------------------
// Initialization
// ------------------------------
window.addEventListener('DOMContentLoaded', () => {
  canvas = document.getElementById('game');
  ctx = canvas.getContext('2d');
  adjustCanvas();
  loadAllImages();
  setupUI();
  setLevelBackground(1);
  loadABI();
  // attempt Privy init early (non-blocking)
  initPrivy().then((ok) => {
    console.info('Privy initialized:', ok);
  }).catch((e) => console.warn('Privy init failed (will init on login):', e));
  // expose MonadID helpers for testing via console
  exposeMonadIDHelpers();
});

window.addEventListener('resize', adjustCanvas);

function adjustCanvas() {
  // Keep canvas square and multiple of CELL, align internal pixels to CSS size
  // Use the rendered CSS size to avoid scaling blur
  const rect = canvas.getBoundingClientRect();
  let cssSize = Math.min(rect.width || 560, rect.height || rect.width || 560);
  if (!cssSize || !isFinite(cssSize)) cssSize = 560; // fallback for initial layout
  const gridSize = Math.max(CELL * 10, Math.floor(cssSize / CELL) * CELL);
  canvas.width = gridSize;
  canvas.height = gridSize;
  width = canvas.width;
  height = canvas.height;
  cols = Math.floor(width / CELL);
  rows = Math.floor(height / CELL);
}

function setLevelBackground(lv) {
  const idx = Math.min(Math.max(lv, 1), 10) - 1;
  const bg = LEVEL_BACKGROUNDS[idx] || '#000';
  // Apply to canvas background via CSS
  canvas.style.background = bg;
}

function setupUI() {
  const startScreen = document.getElementById('start-screen');
  const btnGuest = document.getElementById('btn-guest');
  const btnLogin = document.getElementById('btn-login');
  const gameOverEl = document.getElementById('game-over');
  const btnRestart = document.getElementById('btn-restart');
  const btnExit = document.getElementById('btn-exit');

  btnGuest.addEventListener('click', async () => {
    loggedIn = false;
    await initGame();
    startScreen.classList.remove('show');
  });

  btnLogin.addEventListener('click', async () => {
    await loginWithPrivy();
  });

  btnRestart.addEventListener('click', () => {
    gameOverEl.classList.remove('show');
    initGame();
  });

  btnExit.addEventListener('click', () => {
    gameOverEl.classList.remove('show');
    document.getElementById('start-screen').classList.add('show');
  });

  // Keyboard
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (["arrowup","w"].includes(k)) setDir(0,-1);
    else if (["arrowdown","s"].includes(k)) setDir(0,1);
    else if (["arrowleft","a"].includes(k)) setDir(-1,0);
    else if (["arrowright","d"].includes(k)) setDir(1,0);
    else if (e.code === 'Space') {
      // Toggle pause/resume only when game is active (not on start screen or after game over)
      if (playing) {
        togglePause();
      }
      e.preventDefault();
    }
  });

  // Touch controls
  document.querySelectorAll('#touch-controls button').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = btn.getAttribute('data-dir');
      if (d === 'up') setDir(0,-1);
      if (d === 'down') setDir(0,1);
      if (d === 'left') setDir(-1,0);
      if (d === 'right') setDir(1,0);
    });
  });
}

async function loadABI() {
  try {
    const res = await fetch(ABI_PATH);
    abi = await res.json();
  } catch (e) {
    console.warn('Failed to load ABI:', e);
  }
}

// ------------------------------
// Privy login (placeholder)
// ------------------------------
async function loginWithPrivy() {
  const startScreen = document.getElementById('start-screen');
  const onchainHighscore = document.getElementById('onchain-highscore');
  try {
    if (!window.Privy) {
      alert('Privy SDK not loaded. Proceeding as guest.');
      loggedIn = false;
      await initGame();
      startScreen.classList.remove('show');
      return;
    }

    // Ensure client is initialized
    const ok = await initPrivy();
    if (!ok) throw new Error('Privy init failed');

    // Monad ID login (generic login through Privy)
    const res = await privyClient.login?.({ /* provider hint could go here */ });
    if (!res) throw new Error('Login failed');

    // Attempt to get an injected provider (e.g., Clip wallet)
    if (window.ethereum) {
      provider = new ethers.BrowserProvider(window.ethereum);
      signer = await provider.getSigner();
      if (abi) {
        contract = new ethers.Contract(CONTRACT_ADDRESS, abi, signer);
      }
      loggedIn = true;

      // Fetch on-chain high score
      const addr = await signer.getAddress();
      const hs = await tryGetHighScore(addr);
      highScore = hs ?? (parseInt(localStorage.getItem('highScore')||'0',10));
      onchainHighscore.textContent = `Welcome ${shorten(addr)} • On-chain High: ${highScore}`;
    } else {
      loggedIn = false;
      onchainHighscore.textContent = 'Wallet provider not found. You can still play as guest.';
    }

    await initGame();
    startScreen.classList.remove('show');
  } catch (e) {
    console.error('Privy login error', e);
    alert('Login failed. Playing as guest.');
    loggedIn = false;
    await initGame();
    document.getElementById('start-screen').classList.remove('show');
  }
}

// ------------------------------
// Game Logic
// ------------------------------
async function initGame() {
  resetState();
  updateHUD();
  generateWallsForLevel(level);
  placeFood();
  draw();
  startLoop();
}

function resetState() {
  stopLoop();
  score = 0;
  level = 1;
  foodsEatenThisLevel = 0;
  normalFoodsSinceReward = 0;
  walls = [];
  paused = false;
  // Snake starts centered, length 3
  const startX = Math.floor(cols/2);
  const startY = Math.floor(rows/2);
  snake = [
    { x: startX, y: startY },
    { x: startX-1, y: startY },
    { x: startX-2, y: startY },
  ];
  dir = { x: 1, y: 0 };
  nextDir = { x: 1, y: 0 };
  playing = true;
  // Local high score fallback
  const localHS = parseInt(localStorage.getItem('highScore')||'0',10);
  if (!loggedIn) highScore = localHS;
}

function startLoop() {
  const speed = getSpeedMultiplier(level) || 1.0;
  const tick = Math.max(40, Math.floor(baseTickMs / speed));
  gameInterval = setInterval(step, tick);
}

function stopLoop() {
  if (gameInterval) {
    clearInterval(gameInterval);
    gameInterval = null;
  }
}

function setDir(x, y) {
  // Prevent reversing
  if (x === -dir.x && y === -dir.y) return;
  nextDir = { x, y };
}

function step() {
  if (!playing) return;
  if (paused) return; // early exit when paused
  dir = nextDir;

  const head = { ...snake[0] };
  head.x += dir.x;
  head.y += dir.y;

  // collisions: walls, self, bounds
  if (head.x < 0 || head.y < 0 || head.x >= cols || head.y >= rows) return gameOver();
  if (snake.some(p => p.x === head.x && p.y === head.y)) return gameOver();
  if (walls.some(w => w.x === head.x && w.y === head.y)) return gameOver();

  snake.unshift(head);

  // Food
  if (food && head.x === food.x && head.y === food.y) {
    const isReward = !!food.reward;
    score += isReward ? 5 : 1; // Reward gives +5 points

    foodsEatenThisLevel += 1;
    if (!isReward) {
      normalFoodsSinceReward += 1;
    } else {
      normalFoodsSinceReward = 0; // reset after reward
    }

    // Level up logic using per-level requirement
    if (foodsEatenThisLevel >= foodsRequiredForLevel(level)) {
      if (level < 10) {
        levelUp();
      }
    }

    placeFood(); // create next food
  } else {
    // move forward (remove tail)
    snake.pop();
  }

  draw();
  updateHUD();
}

function draw() {
  ctx.clearRect(0,0,width,height);

  // Draw walls
  ctx.fillStyle = '#7c3aed'; // purple walls
  walls.forEach(w => drawCell(w.x, w.y, CELL, CELL, () => {
    ctx.fillRect(w.x*CELL, w.y*CELL, CELL, CELL);
  }));

  // Draw food
  if (food) {
    const size = food.reward ? REWARD_SIZE : FOOD_SIZE;
    const cx = food.x * CELL + (CELL - size)/2;
    const cy = food.y * CELL + (CELL - size)/2;
    const key = food.reward ? 'reward' : 'food';
    if (imageLoaded[key]) {
      ctx.drawImage(images[key], cx, cy, size, size);
    } else {
      ctx.fillStyle = food.reward ? '#f59e0b' : '#ef4444';
      ctx.beginPath();
      ctx.arc(cx + size/2, cy + size/2, size/2, 0, Math.PI*2);
      ctx.fill();
    }
  }

  // Draw snake
  snake.forEach((seg, i) => {
    const isHead = i === 0;
    const size = isHead ? HEAD_SIZE : BODY_SIZE;
    const cx = seg.x * CELL + (CELL - size)/2;
    const cy = seg.y * CELL + (CELL - size)/2;

    if (isHead) {
      const key = dir.y < 0 ? 'head_up' : dir.y > 0 ? 'head_down' : dir.x < 0 ? 'head_left' : 'head_right';
      if (imageLoaded[key]) {
        ctx.drawImage(images[key], cx, cy, size, size);
      } else {
        ctx.fillStyle = '#10b981';
        ctx.fillRect(cx, cy, size, size);
      }
    } else {
      if (imageLoaded.body) {
        ctx.drawImage(images.body, cx, cy, size, size);
      } else {
        ctx.fillStyle = '#34d399';
        ctx.fillRect(cx, cy, size, size);
      }
    }
  });

  // If paused, overlay a semi-transparent label
  if (paused) {
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#ffffff';
    ctx.font = `${Math.floor(width*0.06)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PAUSED', width/2, height/2);
    ctx.restore();
  }
}

function drawCell(x, y, w, h, drawer) {
  ctx.save();
  drawer();
  ctx.restore();
}

function placeFood() {
  let rewardNext = false;
  if (normalFoodsSinceReward >= REWARD_INTERVAL) {
    rewardNext = true;
  }
  const free = freeCells();
  if (free.length === 0) return; // no space
  const idx = Math.floor(Math.random() * free.length);
  const pos = free[idx];
  food = { x: pos.x, y: pos.y, reward: rewardNext };
}

function freeCells() {
  const occupied = new Set();
  snake.forEach(p => occupied.add(`${p.x},${p.y}`));
  walls.forEach(w => occupied.add(`${w.x},${w.y}`));
  const out = [];
  for (let y=0; y<rows; y++) {
    for (let x=0; x<cols; x++) {
      const key = `${x},${y}`;
      if (!occupied.has(key)) out.push({x,y});
    }
  }
  return out;
}

function generateWallsForLevel(lv) {
  // Deterministic pattern of increasing obstacles per level
  walls = [];
  if (lv <= 1) return; // Level 1: no walls

  // Levels 2-5: keep it passable/easy and randomized each round
  if (lv >= 2 && lv <= 5) {
    const margin = 2;
    const uniq = new Set();
    const add = (x, y) => { const k = `${x},${y}`; if (!uniq.has(k)) { uniq.add(k); walls.push({x,y}); } };

    // Random border pegs
    for (let x = margin; x < cols - margin; x++) {
      if (Math.random() < 0.15) add(x, margin);                         // top
      if (Math.random() < 0.15) add(x, rows - margin - 1);              // bottom
    }
    for (let y = margin + 1; y < rows - margin - 1; y++) {
      if (Math.random() < 0.12) add(margin, y);                         // left
      if (Math.random() < 0.12) add(cols - margin - 1, y);              // right
    }

    // Very sparse interior single pegs
    for (let y = margin + 2; y < rows - margin - 2; y++) {
      for (let x = margin + 2; x < cols - margin - 2; x++) {
        if (Math.random() < 0.04) add(x, y);
      }
    }

    // Clear spawn area (center)
    const startX = Math.floor(cols/2);
    const startY = Math.floor(rows/2);
    walls = walls.filter(w => !(Math.abs(w.x - startX) <= 2 && Math.abs(w.y - startY) <= 1));
    return;
  }

  const margin = 2;
  // Outer frame segments increase with level
  const segments = Math.min(4 + lv, 10);
  for (let i=0; i<segments; i++) {
    // top
    walls.push({ x: margin + i, y: margin });
    // bottom
    walls.push({ x: cols - margin - 1 - i, y: rows - margin - 1 });
  }

  // Add central bars as levels go up
  if (lv >= 3) {
    for (let y = Math.floor(rows/3); y < Math.floor(rows/3)+2; y++) {
      for (let x = 3; x < cols-3; x+=2) walls.push({x,y});
    }
  }
  if (lv >= 5) {
    for (let x = Math.floor(cols/2)-1; x <= Math.floor(cols/2)+1; x++) {
      for (let y = 4; y < rows-4; y+=2) walls.push({x,y});
    }
  }
  if (lv >= 7) {
    for (let x = 2; x < cols-2; x+=4) walls.push({x, y: Math.floor(rows*0.7)});
  }
  if (lv >= 9) {
    for (let y = 2; y < rows-2; y+=4) walls.push({x: Math.floor(cols*0.3), y});
  }

  // Ensure no wall overlaps the starting snake center
  const startX = Math.floor(cols/2);
  const startY = Math.floor(rows/2);
  walls = walls.filter(w => !(Math.abs(w.x - startX) <= 2 && w.y === startY));
}

function updateHUD() {
  document.getElementById('hud-level').textContent = `Level: ${level}`;
  document.getElementById('hud-score').textContent = `Score: ${score}`;
  document.getElementById('hud-highscore').textContent = `High: ${highScore}`;
}

// Per-level food requirement helper
function foodsRequiredForLevel(lv) {
  if (lv <= 5) return 6;
  if (lv <= 8) return 10;
  return 15;
}

async function gameOver() {
  playing = false;
  stopLoop();
  const gameOverEl = document.getElementById('game-over');
  const finalScore = document.getElementById('final-score');
  const finalLevel = document.getElementById('final-level');
  const onchainActions = document.getElementById('onchain-actions');

  finalScore.textContent = `Score: ${score}`;
  finalLevel.textContent = `Level: ${level}`;

  // Local high score fallback
  const localHS = parseInt(localStorage.getItem('highScore')||'0',10);
  if (score > localHS) {
    localStorage.setItem('highScore', String(score));
  }

  if (loggedIn && signer && contract) {
    try {
      const addr = await signer.getAddress();
      const prev = await tryGetHighScore(addr);
      if (prev === null || score > prev) {
        onchainActions.textContent = 'Saving your new high score on-chain...';
        const tx = await contract.setHighScore(score);
        await tx.wait();
        onchainActions.textContent = 'High score saved to Monad testnet!';
        highScore = score;
      } else {
        onchainActions.textContent = 'No new high score. Try again!';
      }
    } catch (e) {
      console.error('setHighScore failed', e);
      onchainActions.textContent = 'Could not save on-chain. Please try again later.';
    }
  } else {
    onchainActions.textContent = 'Play logged in with Clip ID to save your score on-chain.';
  }

  updateHUD();
  gameOverEl.classList.add('show');
}

// ------------------------------
// Ethers helpers
// ------------------------------
async function tryGetHighScore(address) {
  try {
    if (!contract && abi && provider) {
      const ro = new ethers.Contract(CONTRACT_ADDRESS, abi, provider);
      const v = await ro.getHighScore(address);
      return Number(v);
    } else if (contract) {
      const v = await contract.getHighScore(address);
      return Number(v);
    }
  } catch (e) {
    console.warn('getHighScore failed', e);
  }
  return null;
}

function shorten(addr) {
  return addr ? addr.slice(0,6) + '…' + addr.slice(-4) : '';
}

// ------------------------------
// Pause/Resume helpers
// ------------------------------
function togglePause() {
  if (!playing) return;
  paused = !paused;
  if (paused) {
    stopLoop();
    // draw immediately to show paused overlay
    draw();
  } else {
    startLoop();
  }
}

// ------------------------------
// Level Up helper (round complete)
// ------------------------------
function levelUp() {
  // Show round complete overlay, reset snake to head-only, then start next level
  const overlay = document.getElementById('round-complete');
  foodsEatenThisLevel = 0;
  normalFoodsSinceReward = 0;
  level += 1;

  paused = true;
  stopLoop();
  // Reset snake to single head at center for new level
  const startX = Math.floor(cols/2);
  const startY = Math.floor(rows/2);
  snake = [ { x: startX, y: startY } ];
  dir = { x: 1, y: 0 };
  nextDir = { x: 1, y: 0 };

  generateWallsForLevel(level);
  setLevelBackground(level);
  placeFood();
  updateHUD();
  draw();

  if (overlay) overlay.classList.add('show');
  setTimeout(() => {
    if (overlay) overlay.classList.remove('show');
    paused = false;
    startLoop();
  }, 1200);
}
