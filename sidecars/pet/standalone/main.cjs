'use strict';

// Standalone transparent always-on-top Electron shell for Hagemi on macOS.
// Uses a compact movable window sized to the pet bounding box so dragging smoothly
// crosses multiple displays while keeping transparent pixels click-through.
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_PET_SIZE,
  clampPetToArea,
  clampPetToUnion,
  computeWindowLayout,
  defaultPetPosition,
  displayUnion,
  hitRectFromWindow,
  intCoord,
  petFromWindow,
} = require('./layout.cjs');

function argValue(name, fallback = '') {
  const prefix = `--${name}=`;
  for (let i = 0; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg.startsWith(prefix)) return arg.slice(prefix.length);
    if (arg === `--${name}` && process.argv[i + 1]) return process.argv[i + 1];
  }
  return fallback;
}

const DATA_DIR = argValue('data-dir') || path.join(os.homedir(), '.gemini', 'antigravity', 'hagemi-pet');
const PAGE_URL = argValue('url');
const PARENT_PID = Number(argValue('parent-pid')) || 0;
const POS_FILE = path.join(DATA_DIR, 'standalone-window.json');
const LOG_FILE = path.join(DATA_DIR, 'standalone.log');
const LOG_LIMIT = 256 * 1024;
const LOG_KEEP = 64 * 1024;

const POINTER_NEAR_MS = 60;
const POINTER_FAR_MS = 250;
const POINTER_NEAR_MARGIN = 80;

function logLine(level, ...parts) {
  const line = `[${new Date().toISOString()}] ${level} ${parts
    .map(part => (typeof part === 'string' ? part : JSON.stringify(part)))
    .join(' ')}\n`;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line);
    const info = fs.statSync(LOG_FILE);
    if (info.size > LOG_LIMIT) {
      const tail = fs.readFileSync(LOG_FILE, 'utf8').slice(-LOG_KEEP);
      fs.writeFileSync(LOG_FILE, tail.slice(tail.indexOf('\n') + 1));
    }
  } catch {
    /* Non-fatal: logging must never block the floating pet window. */
  }
}

process.on('uncaughtException', error => {
  logLine('error', 'uncaughtException', error?.stack || String(error));
});
process.on('unhandledRejection', reason => {
  logLine('error', 'unhandledRejection', reason?.stack || String(reason));
});

function isAllowedExternalUrl(raw) {
  try {
    const parsed = new URL(String(raw || ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function readPosition() {
  try {
    const raw = JSON.parse(fs.readFileSync(POS_FILE, 'utf8'));
    if (raw && raw.v === 2 && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      return { x: Math.round(raw.x), y: Math.round(raw.y) };
    }
  } catch {
    /* First run or invalid file falls back to primary workArea bottom-right. */
  }
  return null;
}

function writePosition(petX, petY) {
  const cx = intCoord(petX);
  const cy = intCoord(petY);
  if (cx === null || cy === null) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(POS_FILE, JSON.stringify({ v: 2, x: cx, y: cy }));
  } catch (error) {
    logLine('warn', 'position save failed', error?.message || String(error));
  }
}

let mainWindow = null;
const windowStates = new WeakMap();

function stateOf(win) {
  return windowStates.get(win) || null;
}

function applyIgnore(win, ignore) {
  if (!win || win.isDestroyed()) return;
  const st = stateOf(win);
  const flag = !!ignore;
  if (st && st.ignoring === flag) return;
  if (st) st.ignoring = flag;
  if (flag) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
}

// Always pass explicit width/height so macOS does not rescale the window when crossing Retina displays.
function safeSetBounds(win, x, y, width, height, tag) {
  if (!win || win.isDestroyed()) return false;
  const cx = intCoord(x);
  const cy = intCoord(y);
  const cw = intCoord(width);
  const ch = intCoord(height);
  if (cx === null || cy === null || cw === null || ch === null || cw <= 0 || ch <= 0) {
    logLine('warn', `setBounds skipped (${tag})`, { x, y, width, height });
    return false;
  }
  const cur = win.getBounds();
  if (cur.x === cx && cur.y === cy && cur.width === cw && cur.height === ch) return true;
  win.setBounds({ x: cx, y: cy, width: cw, height: ch }, false);
  return true;
}

function savePetPosition(win) {
  if (!win || win.isDestroyed()) return;
  const st = stateOf(win);
  const pet = petFromWindow(win.getBounds(), st && st.layout);
  if (pet) writePosition(pet.x, pet.y);
}

function pointInRect(point, rect) {
  return point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
}

function refreshPointerHit(win, cursorPoint = null) {
  if (!win || win.isDestroyed()) return false;
  const st = stateOf(win);
  if (!st) return false;
  const point = cursorPoint || screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const hit = hitRectFromWindow(bounds, st.layout);
  const near = point.x >= hit.left - POINTER_NEAR_MARGIN
    && point.x < hit.right + POINTER_NEAR_MARGIN
    && point.y >= hit.top - POINTER_NEAR_MARGIN
    && point.y < hit.bottom + POINTER_NEAR_MARGIN;

  if (st.inputBusy || st.overlayActive || st.dragState) {
    applyIgnore(win, false);
    return true;
  }

  let interactive = pointInRect(point, hit);
  if (!interactive && st.bubbleRect) {
    interactive = pointInRect(point, {
      left: bounds.x + st.bubbleRect.left,
      top: bounds.y + st.bubbleRect.top,
      right: bounds.x + st.bubbleRect.right,
      bottom: bounds.y + st.bubbleRect.bottom,
    });
  }
  applyIgnore(win, !interactive);
  return near || interactive;
}

function workAreaForPet(pet, petSize) {
  const center = { x: Math.round(pet.x + petSize / 2), y: Math.round(pet.y + petSize / 2) };
  return screen.getDisplayNearestPoint(center).workArea;
}

function applyLayoutToWindow(win, request, { clampToNearest = false, save = false, push = false, tag = 'layout' } = {}) {
  if (!win || win.isDestroyed()) return null;
  const st = stateOf(win);
  if (!st) return null;

  const bounds = win.getBounds();
  const currentPet = petFromWindow(bounds, st.layout) || {
    x: bounds.x + st.layout.left,
    y: bounds.y + st.layout.top,
  };
  const nextPetSize = Number(request?.petSize) > 0 ? Math.round(Number(request.petSize)) : st.layout.petSize;
  const area = workAreaForPet(currentPet, nextPetSize);
  const pet = clampToNearest ? clampPetToArea(currentPet.x, currentPet.y, nextPetSize, area) : currentPet;
  const bubble = request?.bubble !== undefined ? !!request.bubble : st.layoutRequest.bubble;
  const hud = request?.hud !== undefined ? !!request.hud : st.layoutRequest.hud;
  const overlay = request?.overlay !== undefined ? request.overlay : st.layoutRequest.overlay;

  const next = computeWindowLayout({ pet, petSize: nextPetSize, area, bubble, hud, overlay });
  if (!next) return st.layout;

  st.layout = next;
  st.layoutRequest = { petSize: next.petSize, bubble, hud, overlay };
  st.overlayActive = !!(overlay && Number(overlay.width) > 0 && Number(overlay.height) > 0);

  safeSetBounds(win, next.x, next.y, next.width, next.height, tag);
  if (save) savePetPosition(win);
  if (push && !win.webContents.isDestroyed()) {
    win.webContents.send('hagemi:layout-state', next);
  }
  refreshPointerHit(win);
  return next;
}

ipcMain.handle('hagemi:layout', (event, request) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return null;
  const st = stateOf(win);
  if (!st) return null;
  if (st.dragState) return st.layout;
  return applyLayoutToWindow(win, request || {}, { clampToNearest: false, save: false, push: false, tag: 'ipc-layout' });
});

ipcMain.on('hagemi:busy', (event, active) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = stateOf(win);
  if (!win || win.isDestroyed() || !st) return;
  st.inputBusy = !!active;
  if (st.inputBusy) applyIgnore(win, false);
  else refreshPointerHit(win);
});

ipcMain.on('hagemi:drag-start', event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = stateOf(win);
  if (!win || win.isDestroyed() || !st) return;
  st.dragState = {
    startCursor: screen.getCursorScreenPoint(),
    startBounds: win.getBounds(),
  };
  st.inputBusy = true;
  applyIgnore(win, false);
});

ipcMain.on('hagemi:drag-move', event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = stateOf(win);
  if (!win || win.isDestroyed() || !st) return;
  if (!st.dragState) {
    st.dragState = {
      startCursor: screen.getCursorScreenPoint(),
      startBounds: win.getBounds(),
    };
  }
  const cursor = screen.getCursorScreenPoint();
  const rawWinX = st.dragState.startBounds.x + (cursor.x - st.dragState.startCursor.x);
  const rawWinY = st.dragState.startBounds.y + (cursor.y - st.dragState.startCursor.y);
  const rawPetX = rawWinX + st.layout.left;
  const rawPetY = rawWinY + st.layout.top;
  const union = displayUnion(screen.getAllDisplays());
  const clamped = clampPetToUnion(rawPetX, rawPetY, st.layout.petSize, union);
  safeSetBounds(
    win,
    clamped.x - st.layout.left,
    clamped.y - st.layout.top,
    st.layout.width,
    st.layout.height,
    'drag-move',
  );
});

ipcMain.on('hagemi:drag-end', event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = stateOf(win);
  if (!win || win.isDestroyed() || !st) return;
  st.dragState = null;
  st.inputBusy = false;
  applyLayoutToWindow(win, {}, { clampToNearest: true, save: true, push: true, tag: 'drag-end' });
});

ipcMain.on('hagemi:bubble-rect', (event, rect) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = stateOf(win);
  if (!win || win.isDestroyed() || !st) return;
  if (
    rect
    && typeof rect.left === 'number'
    && typeof rect.top === 'number'
    && typeof rect.right === 'number'
    && typeof rect.bottom === 'number'
    && [rect.left, rect.top, rect.right, rect.bottom].every(Number.isFinite)
    && rect.right > rect.left
    && rect.bottom > rect.top
  ) {
    st.bubbleRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  } else {
    st.bubbleRect = null;
  }
  refreshPointerHit(win);
});

ipcMain.on('hagemi:open-external', (_event, raw) => {
  if (isAllowedExternalUrl(raw)) shell.openExternal(raw).catch(() => {});
});

function createWindow() {
  if (!PAGE_URL) {
    logLine('error', 'missing --url argument');
    app.quit();
    return null;
  }

  const saved = readPosition();
  const primaryArea = screen.getPrimaryDisplay().workArea;
  const rawPet = saved || defaultPetPosition(primaryArea, DEFAULT_PET_SIZE);
  const area = workAreaForPet(rawPet, DEFAULT_PET_SIZE);
  const pet = clampPetToArea(rawPet.x, rawPet.y, DEFAULT_PET_SIZE, area);
  const initialLayout = computeWindowLayout({ pet, petSize: DEFAULT_PET_SIZE, area });

  const win = new BrowserWindow({
    x: initialLayout.x,
    y: initialLayout.y,
    width: initialLayout.width,
    height: initialLayout.height,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  windowStates.set(win, {
    layout: initialLayout,
    layoutRequest: { petSize: initialLayout.petSize, bubble: false, hud: false, overlay: null },
    inputBusy: false,
    overlayActive: false,
    bubbleRect: null,
    dragState: null,
    ignoring: null,
  });

  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  applyIgnore(win, true);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.showInactive();
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setAlwaysOnTop(true, 'floating');
  });

  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    const st = stateOf(win);
    if (st) win.webContents.send('hagemi:layout-state', st.layout);
  });

  win.webContents.on('did-fail-load', (_event, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    logLine('warn', 'did-fail-load', { code, desc, url });
    setTimeout(() => {
      if (!win.isDestroyed()) win.loadURL(PAGE_URL);
    }, 1500);
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadURL(PAGE_URL);
  mainWindow = win;
  return win;
}

function startPointerPoll() {
  let lastCursorX = null;
  let lastCursorY = null;

  const tick = () => {
    const point = screen.getCursorScreenPoint();
    const cursorMoved = point.x !== lastCursorX || point.y !== lastCursorY;
    lastCursorX = point.x;
    lastCursorY = point.y;

    let near = false;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      if (refreshPointerHit(win, point)) near = true;
      if (cursorMoved && !win.webContents.isDestroyed()) {
        const bounds = win.getBounds();
        win.webContents.send('hagemi:cursor', {
          x: Math.round(point.x - bounds.x),
          y: Math.round(point.y - bounds.y),
        });
      }
    }

    setTimeout(tick, near ? POINTER_NEAR_MS : POINTER_FAR_MS);
  };

  setTimeout(tick, POINTER_NEAR_MS);
}

function syncDisplayBounds() {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    applyLayoutToWindow(win, {}, { clampToNearest: true, save: true, push: true, tag: 'display-sync' });
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function watchHostStdin() {
  if (process.env.HAGEMI_NO_STDIN_GUARD === '1') return;
  // On Windows, electron.exe is a GUI-subsystem binary without a console stdin handle,
  // so process.stdin emits EOF/error immediately even when spawned with piped stdio.
  if (process.platform === 'win32') {
    if (PARENT_PID > 0) {
      const timer = setInterval(() => {
        if (!isProcessAlive(PARENT_PID)) app.quit();
      }, 2000);
      timer.unref?.();
    }
    return;
  }
  process.stdin.on('end', () => app.quit());
  process.stdin.on('close', () => app.quit());
  process.stdin.on('error', () => app.quit());
  process.stdin.resume();
}

app.setName('hagemi-pet-standalone');
app.setPath('userData', path.join(DATA_DIR, 'electron-userdata'));
app.dock?.hide();

app.whenReady().then(() => {
  screen.on('display-metrics-changed', syncDisplayBounds);
  screen.on('display-added', syncDisplayBounds);
  screen.on('display-removed', syncDisplayBounds);
  createWindow();
  startPointerPoll();
  watchHostStdin();
  logLine('info', 'standalone shell started', { pid: process.pid });
});

app.on('window-all-closed', () => app.quit());
