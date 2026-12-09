import 'dotenv/config';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { spawn, spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { homedir } from 'os';
import { createServer, request as httpRequest } from 'http';
import { randomBytes, createHash, timingSafeEqual } from 'crypto';
import bcrypt from 'bcryptjs';
import {
  readFileSync, writeFileSync, existsSync, renameSync, mkdirSync,
  openSync, fsyncSync, closeSync, statSync, readdirSync,
} from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const PORT = num(process.env.PORT, 80);
const AUTH_USERNAME = process.env.AUTH_USERNAME || process.env.AUTH_PHONE;
const AUTH_PASSWORD = process.env.AUTH_PASSWORD;
const AUTH_PASSWORD_HASH = process.env.AUTH_PASSWORD_HASH;
const BCRYPT_COST = 10;
const GO2RTC_URL = process.env.GO2RTC_URL || 'http://127.0.0.1:1984';
const GATE_API_URL = (process.env.GATE_API_URL || 'http://127.0.0.1:8005').replace(/\/+$/, '');
const GATE_TIMEOUT_MS = 3000;
const FFMPEG_LOGLEVEL = process.env.FFMPEG_LOGLEVEL || 'error';

const DATA_DIR = process.env.DATA_DIR || __dirname;
const USERS_FILE = join(DATA_DIR, 'users.json');
const CAMERAS_FILE = join(DATA_DIR, 'cameras.json');
const SESSIONS_FILE = join(DATA_DIR, 'sessions.json');

const SESSION_TTL_MS = num(process.env.SESSION_TTL_HOURS, 720) * 3600_000;
const STREAM_IDLE_TIMEOUT_MS = num(process.env.STREAM_IDLE_TIMEOUT_SEC, 60) * 1000;
const STREAM_STALL_TIMEOUT_MS = num(process.env.STREAM_STALL_TIMEOUT_SEC, 20) * 1000;
const WS_MAX_BUFFERED_BYTES = num(process.env.WS_MAX_BUFFERED_MB, 8) * 1024 * 1024;
const SWEEP_INTERVAL_MS = 15_000;
const RESTART_MAX_DELAY_MS = 30_000;
const FIRST_STREAM_ID = 9900;

if (!AUTH_USERNAME || !(AUTH_PASSWORD || AUTH_PASSWORD_HASH)) {
  console.warn('[auth] AUTH_USERNAME (or AUTH_PHONE) / AUTH_PASSWORD not set: admin login is disabled');
}

const redact = (s) => String(s).replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');

mkdirSync(DATA_DIR, { recursive: true });

for (const file of [USERS_FILE, CAMERAS_FILE, SESSIONS_FILE]) {
  if (existsSync(file) && statSync(file).isDirectory()) {
    console.error(`[data] ${file} is a directory, not a file. Remove it and restart.`);
    process.exit(1);
  }
}

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  const raw = readFileSync(file, 'utf8');
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try { renameSync(file, backup); } catch {}
    console.error(`[data] ${file} is not valid JSON (${err.message}); kept as ${backup}`);
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeFileSync(fd, JSON.stringify(data, null, 2));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

const asArray = (v) => (Array.isArray(v) ? v : []);
const loadUsers = () => asArray(readJson(USERS_FILE, []));
const saveUsers = (users) => writeJson(USERS_FILE, users);
const loadCameras = () => asArray(readJson(CAMERAS_FILE, []));
const saveCameras = (cameras) => writeJson(CAMERAS_FILE, cameras);

function nextFreeStreamId(used) {
  let id = FIRST_STREAM_ID;
  while (used.has(id)) id++;
  return id;
}

function repairCameraStreamIds() {
  const cameras = loadCameras();
  const all = new Set(cameras.map((c) => c.wsPort));
  const seen = new Set();
  let changed = false;
  for (const camera of cameras) {
    if (Number.isInteger(camera.wsPort) && !seen.has(camera.wsPort)) {
      seen.add(camera.wsPort);
      continue;
    }
    const id = nextFreeStreamId(all);
    console.warn(`[cameras] "${camera.name}" had duplicate stream id ${camera.wsPort}; now ${id}`);
    camera.wsPort = id;
    all.add(id);
    seen.add(id);
    changed = true;
  }
  if (changed) saveCameras(cameras);
}

if (!existsSync(USERS_FILE) && !existsSync(CAMERAS_FILE)) {
  console.warn(`[data] No users.json or cameras.json in ${DATA_DIR}. If you are upgrading, move your existing files there.`);
}
repairCameraStreamIds();

const sessions = new Map();
let sessionsDirty = false;

function loadSessions() {
  const stored = readJson(SESSIONS_FILE, {});
  const now = Date.now();
  const usernames = new Set(loadUsers().map((u) => u.username));
  for (const [token, s] of Object.entries(stored || {})) {
    if (!s || !(s.expiresAt > now)) continue;
    const stillValid = s.isAdmin ? s.username === AUTH_USERNAME : usernames.has(s.username);
    if (stillValid) sessions.set(token, s);
  }
}

function persistSessions() {
  if (!sessionsDirty) return;
  sessionsDirty = false;
  try {
    writeJson(SESSIONS_FILE, Object.fromEntries(sessions));
  } catch (err) {
    sessionsDirty = true;
    console.error('[sessions] save failed:', err.message);
  }
}

function createSession(username, isAdmin) {
  const token = randomBytes(32).toString('hex');
  sessions.set(token, { username, isAdmin, expiresAt: Date.now() + SESSION_TTL_MS });
  sessionsDirty = true;
  persistSessions();
  return token;
}

function getSession(token) {
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expiresAt <= Date.now()) {
    sessions.delete(token);
    sessionsDirty = true;
    return null;
  }
  return s;
}

function touchSession(s) {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  if (expiresAt - s.expiresAt > 3600_000) {
    s.expiresAt = expiresAt;
    sessionsDirty = true;
  }
}

function pruneSessions() {
  const now = Date.now();
  for (const [token, s] of sessions) {
    if (s.expiresAt <= now) {
      sessions.delete(token);
      sessionsDirty = true;
    }
  }
}

function deleteSessionsFor(username) {
  for (const [token, s] of sessions) {
    if (s.username === username) {
      sessions.delete(token);
      sessionsDirty = true;
    }
  }
  persistSessions();
}

loadSessions();

function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

async function checkAdminPassword(password) {
  if (AUTH_PASSWORD_HASH) return bcrypt.compare(password, AUTH_PASSWORD_HASH);
  if (AUTH_PASSWORD) return safeEqual(password, AUTH_PASSWORD);
  return false;
}

async function checkUserPassword(user, password) {
  if (user.passwordHash) return bcrypt.compare(password, user.passwordHash);
  if (typeof user.password === 'string') return safeEqual(password, user.password);
  return false;
}

const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60_000;
const loginFailures = new Map();

function isLoginLocked(key) {
  const f = loginFailures.get(key);
  if (!f) return false;
  if (Date.now() - f.first > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return false;
  }
  return f.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(key) {
  const now = Date.now();
  let f = loginFailures.get(key);
  if (!f || now - f.first > LOGIN_WINDOW_MS) {
    if (loginFailures.size >= 10_000) loginFailures.clear();
    f = { count: 0, first: now };
    loginFailures.set(key, f);
  }
  f.count++;
}

function pruneLoginFailures() {
  const now = Date.now();
  for (const [key, f] of loginFailures) {
    if (now - f.first > LOGIN_WINDOW_MS) loginFailures.delete(key);
  }
}

function requireAuth(req, res, next) {
  const token = req.headers['x-session-token'];
  const session = getSession(token);
  if (!session) {
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
  touchSession(session);
  req.session = session;
  next();
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (!req.session.isAdmin) return res.status(403).json({ success: false, message: 'Forbidden' });
    next();
  });
}

function searchFfmpegInDir(dir, depth = 0) {
  if (depth > 3) return null;
  let items;
  try {
    items = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const exe = items.find((item) => item.isFile() && item.name.toLowerCase() === 'ffmpeg.exe');
  if (exe) return join(dir, exe.name);
  for (const item of items) {
    if (!item.isDirectory() || item.name.startsWith('.')) continue;
    const found = searchFfmpegInDir(join(dir, item.name), depth + 1);
    if (found) return found;
  }
  return null;
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  if (process.platform !== 'win32') return 'ffmpeg';
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0) return 'ffmpeg';

  const home = homedir();
  const wingetBase = join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
  let wingetDirs = [];
  try {
    wingetDirs = readdirSync(wingetBase).filter((d) => d.toLowerCase().includes('ffmpeg'));
  } catch {}
  for (const dir of wingetDirs) {
    const found = searchFfmpegInDir(join(wingetBase, dir));
    if (found) return found;
  }

  const candidates = [
    join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    join(home, 'scoop', 'apps', 'ffmpeg', 'current', 'bin', 'ffmpeg.exe'),
  ];
  return candidates.find((p) => existsSync(p)) || 'ffmpeg';
}

const FFMPEG_PATH = findFfmpeg();
const streams = new Map();

console.log(`Using FFmpeg: ${FFMPEG_PATH}`);

function findCameraByStreamId(id) {
  return loadCameras().find((c) => String(c.wsPort) === String(id));
}

function ensureStream(camera) {
  const id = String(camera.wsPort);
  const existing = streams.get(id);
  if (existing && existing.rtspUrl === camera.rtspUrl) return existing;
  if (existing) stopStream(id, 'camera changed');

  const stream = {
    id,
    rtspUrl: camera.rtspUrl,
    clients: new Set(),
    ffmpeg: null,
    stopped: false,
    restarts: 0,
    restartTimer: null,
    startedAt: 0,
    lastDataAt: 0,
    lastClientAt: Date.now(),
    logWindowStart: 0,
    logLines: 0,
    logSuppressed: 0,
  };
  streams.set(id, stream);
  console.log(`[stream ${id}] starting ${redact(camera.rtspUrl)}`);
  spawnFfmpeg(stream);
  return stream;
}

function spawnFfmpeg(stream) {
  if (stream.stopped) return;

  const args = [
    '-hide_banner',
    '-nostats',
    '-loglevel', FFMPEG_LOGLEVEL,
    '-rtsp_transport', 'tcp',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    '-i', stream.rtspUrl,
    '-f', 'mpegts',
    '-codec:v', 'mpeg1video',
    '-s', process.env.STREAM_RESOLUTION || '640x480',
    '-b:v', process.env.STREAM_BITRATE || '1000k',
    '-bf', '0',
    '-q:v', process.env.STREAM_QUALITY || '5',
    '-r', process.env.STREAM_FPS || '25',
    '-threads', process.env.STREAM_THREADS || '2',
    '-an',
    '-flush_packets', '1',
    'pipe:1',
  ];

  let proc;
  try {
    proc = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    console.error(`[stream ${stream.id}] spawn failed: ${err.message}`);
    scheduleRestart(stream);
    return;
  }

  stream.ffmpeg = proc;
  stream.startedAt = Date.now();
  stream.lastDataAt = Date.now();

  proc.stdout.on('data', (chunk) => {
    stream.lastDataAt = Date.now();
    broadcast(stream, chunk);
  });
  proc.stderr.on('data', (data) => logFfmpeg(stream, data));

  let exited = false;
  const onExit = (why) => {
    if (exited) return;
    exited = true;
    if (stream.ffmpeg === proc) stream.ffmpeg = null;
    if (stream.stopped) return;
    console.warn(`[stream ${stream.id}] ffmpeg ${why}`);
    scheduleRestart(stream);
  };
  proc.on('error', (err) => onExit(`error: ${err.message}`));
  proc.on('close', (code, signal) => onExit(`exited (code=${code}, signal=${signal})`));
}

function scheduleRestart(stream) {
  if (stream.stopped || stream.restartTimer) return;
  if (stream.startedAt && Date.now() - stream.startedAt > 60_000) stream.restarts = 0;
  const delay = Math.min(RESTART_MAX_DELAY_MS, 1000 * 2 ** stream.restarts);
  stream.restarts++;
  console.log(`[stream ${stream.id}] restarting ffmpeg in ${delay / 1000}s`);
  stream.restartTimer = setTimeout(() => {
    stream.restartTimer = null;
    spawnFfmpeg(stream);
  }, delay);
}

function killProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try { proc.kill('SIGTERM'); } catch {}
  const timer = setTimeout(() => {
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch {}
    }
  }, 5000);
  timer.unref();
  proc.once('close', () => clearTimeout(timer));
}

function broadcast(stream, chunk) {
  for (const ws of stream.clients) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (ws.bufferedAmount > WS_MAX_BUFFERED_BYTES) {
      console.warn(`[stream ${stream.id}] dropping slow client (${ws.bufferedAmount} bytes queued)`);
      ws.terminate();
      continue;
    }
    ws.send(chunk);
  }
}

function logFfmpeg(stream, data) {
  const now = Date.now();
  if (now - stream.logWindowStart > 60_000) {
    if (stream.logSuppressed) {
      console.log(`[ffmpeg ${stream.id}] (${stream.logSuppressed} more lines suppressed)`);
    }
    stream.logWindowStart = now;
    stream.logLines = 0;
    stream.logSuppressed = 0;
  }
  for (const line of data.toString().split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    if (stream.logLines < 20) {
      stream.logLines++;
      console.log(`[ffmpeg ${stream.id}] ${redact(text)}`);
    } else {
      stream.logSuppressed++;
    }
  }
}

function stopStream(id, reason = 'stopped') {
  const stream = streams.get(id);
  if (!stream) return false;
  stream.stopped = true;
  streams.delete(id);
  clearTimeout(stream.restartTimer);
  stream.restartTimer = null;
  killProcess(stream.ffmpeg);
  stream.ffmpeg = null;
  for (const ws of stream.clients) {
    try { ws.close(1001, reason); } catch {}
  }
  stream.clients.clear();
  console.log(`[stream ${id}] stopped (${reason})`);
  return true;
}

const sweepTimer = setInterval(() => {
  const now = Date.now();
  for (const stream of streams.values()) {
    for (const ws of stream.clients) {
      if (ws.isAlive === false || !getSession(ws.token)) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
      touchSession(getSession(ws.token));
    }

    if (stream.clients.size > 0) {
      stream.lastClientAt = now;
    } else if (now - stream.lastClientAt > STREAM_IDLE_TIMEOUT_MS) {
      stopStream(stream.id, 'no viewers');
      continue;
    }

    if (stream.ffmpeg && now - stream.lastDataAt > STREAM_STALL_TIMEOUT_MS) {
      console.warn(`[stream ${stream.id}] no data for ${Math.round((now - stream.lastDataAt) / 1000)}s, restarting ffmpeg`);
      stream.lastDataAt = now;
      killProcess(stream.ffmpeg);
    }
  }
  pruneSessions();
  persistSessions();
  pruneLoginFailures();
}, SWEEP_INTERVAL_MS);

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-session-token');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()), streams: streams.size });
});

// src always comes from cameras.json: go2rtc runs `exec:` sources as commands.
app.use('/api/go2rtc', requireAuth, (req, res) => {
  const incoming = new URL(req.url, 'http://localhost');
  const isWebrtc = incoming.pathname === '/api/webrtc';
  const name = incoming.searchParams.get(isWebrtc ? 'src' : 'name') || '';
  const camera = loadCameras().find((c) => `cam_${c.id}` === name);

  let path;
  if (camera && req.method === 'PUT' && incoming.pathname === '/api/streams') {
    path = `/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(camera.rtspUrl)}`;
  } else if (camera && req.method === 'POST' && isWebrtc) {
    path = `/api/webrtc?src=${encodeURIComponent(name)}`;
  } else {
    return res.status(403).json({ success: false, message: 'Forbidden' });
  }

  const target = new URL(GO2RTC_URL);
  const headers = { ...req.headers, host: target.host };
  delete headers['x-session-token'];
  const proxy = httpRequest({
    hostname: target.hostname,
    port: target.port || 1984,
    path,
    method: req.method,
    headers,
  }, (upstream) => {
    res.writeHead(upstream.statusCode, upstream.headers);
    upstream.pipe(res);
  });
  proxy.setTimeout(15_000, () => proxy.destroy(new Error('timeout')));
  proxy.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.status(502).json({ success: false, message: 'go2rtc unavailable' });
  });
  req.pipe(proxy);
});

app.use(express.json());

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ success: false, message: 'Username and password are required' });
  }

  const key = username.toLowerCase();
  if (isLoginLocked(key)) {
    return res.status(429).json({ success: false, message: 'Too many failed attempts. Try again later.' });
  }

  let isAdmin = false;
  if (AUTH_USERNAME && username === AUTH_USERNAME && await checkAdminPassword(password)) {
    isAdmin = true;
  } else {
    const users = loadUsers();
    const user = users.find((u) => u.username === username);
    if (!user || !(await checkUserPassword(user, password))) {
      recordLoginFailure(key);
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }
    if (!user.passwordHash) {
      user.passwordHash = await bcrypt.hash(password, BCRYPT_COST);
      delete user.password;
      saveUsers(users);
    }
  }

  loginFailures.delete(key);
  const token = createSession(username, isAdmin);
  res.json({ success: true, token, isAdmin, username });
});

app.post('/api/logout', (req, res) => {
  const token = req.headers['x-session-token'];
  if (token && sessions.delete(token)) {
    sessionsDirty = true;
    persistSessions();
  }
  res.json({ success: true });
});

app.get('/api/users', requireAdmin, (req, res) => {
  res.json(loadUsers().map((u) => ({ username: u.username })));
});

app.post('/api/users', requireAdmin, async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, message: 'Username and password are required' });
  }
  if (username === AUTH_USERNAME) {
    return res.status(400).json({ success: false, message: 'Cannot create user with admin username' });
  }
  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ success: false, message: 'Username and password must be strings' });
  }
  if (loadUsers().find((u) => u.username === username)) {
    return res.status(400).json({ success: false, message: 'User already exists' });
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const users = loadUsers();
  if (users.find((u) => u.username === username)) {
    return res.status(400).json({ success: false, message: 'User already exists' });
  }
  users.push({ username, passwordHash });
  saveUsers(users);
  res.json({ success: true });
});

app.delete('/api/users/:username', requireAdmin, (req, res) => {
  const { username } = req.params;
  const users = loadUsers();
  const idx = users.findIndex((u) => u.username === username);
  if (idx === -1) return res.status(404).json({ success: false, message: 'User not found' });
  users.splice(idx, 1);
  saveUsers(users);
  deleteSessionsFor(username);
  res.json({ success: true });
});

app.get('/api/cameras', requireAuth, (req, res) => {
  const cameras = loadCameras();
  res.json(req.session.isAdmin ? cameras : cameras.map(({ rtspUrl, ...camera }) => camera));
});

app.post('/api/cameras', requireAdmin, (req, res) => {
  const { name, rtspUrl } = req.body || {};
  if (!name || !rtspUrl) {
    return res.status(400).json({ success: false, message: 'name and rtspUrl are required' });
  }
  const cameras = loadCameras();
  const ids = new Set(cameras.map((c) => c.id));
  let id = Date.now();
  while (ids.has(id)) id++;
  const camera = { id, name, rtspUrl, wsPort: nextFreeStreamId(new Set(cameras.map((c) => c.wsPort))) };
  cameras.push(camera);
  saveCameras(cameras);
  res.json({ success: true, camera });
});

app.delete('/api/cameras/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const cameras = loadCameras();
  const idx = cameras.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ success: false, message: 'Camera not found' });
  const [removed] = cameras.splice(idx, 1);
  saveCameras(cameras);
  stopStream(String(removed.wsPort), 'camera deleted');
  res.json({ success: true });
});

app.get('/api/check-ffmpeg', requireAuth, (req, res) => {
  let answered = false;
  const reply = (available) => {
    if (answered) return;
    answered = true;
    res.json({ available });
  };
  const ffmpeg = spawn(FFMPEG_PATH, ['-version'], { stdio: 'ignore' });
  ffmpeg.on('error', () => reply(false));
  ffmpeg.on('close', (code) => reply(code === 0));
});

app.post('/api/start-stream', requireAuth, (req, res) => {
  const { wsPort } = req.body || {};
  if (wsPort === undefined || wsPort === null || wsPort === '') {
    return res.status(400).json({ success: false, message: 'wsPort is required' });
  }
  const camera = findCameraByStreamId(wsPort);
  if (!camera) {
    return res.status(404).json({ success: false, message: 'Unknown camera' });
  }
  const alreadyRunning = streams.has(String(camera.wsPort));
  ensureStream(camera);
  res.json({
    success: true,
    message: alreadyRunning ? 'Stream already running' : 'Stream started',
    ws_url: `/ws/stream/${camera.wsPort}`,
    port: camera.wsPort,
  });
});

app.post('/api/stop-stream', requireAdmin, (req, res) => {
  const { wsPort } = req.body || {};
  const id = String(wsPort);
  if (!stopStream(id)) {
    return res.json({ success: false, message: `No stream found [${id}]` });
  }
  res.json({ success: true, message: 'Stream stopped', port: wsPort });
});

app.get('/api/streams', requireAuth, (req, res) => {
  res.json(Array.from(streams.values()).map((s) => ({
    port: s.id,
    rtsp_url: redact(s.rtspUrl),
    ws_url: `/ws/stream/${s.id}`,
    active: !!s.ffmpeg,
    viewers: s.clients.size,
  })));
});

const gateLog = new Map();

function recordGate(gateId, entry) {
  gateLog.set(gateId, { ...entry, at: Date.now() });
}

function parseGateState(body) {
  try {
    const { state } = JSON.parse(body);
    return typeof state === 'boolean' ? state : null;
  } catch {
    return null;
  }
}

app.get('/api/gate', requireAuth, (req, res) => {
  res.json(Object.fromEntries(gateLog));
});

app.get('/api/gate/:gateId', requireAuth, async (req, res) => {
  const { gateId } = req.params;
  const { control } = req.query;
  if (!/^[a-z0-9_-]+$/.test(gateId) || (control !== 'open' && control !== 'close')) {
    return res.status(400).json({ success: false, message: 'Invalid gate id or control' });
  }

  const who = req.session.username;
  try {
    const upstream = await fetch(`${GATE_API_URL}/api/v1/gate/${gateId}?control=${control}`, {
      signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
    });
    const body = await upstream.text();
    console.log(`[gate] ${who} ${control} ${gateId} -> ${upstream.status}`);
    if (!upstream.ok) {
      const message = `Gate API returned HTTP ${upstream.status}`;
      recordGate(gateId, { control, by: who, ok: false, state: null, message });
      return res.status(502).json({ success: false, message });
    }
    recordGate(gateId, { control, by: who, ok: true, state: parseGateState(body) });
    res.status(200).type(upstream.headers.get('content-type') || 'application/json').send(body);
  } catch (err) {
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
    const message = timedOut ? `Gate API did not answer within ${GATE_TIMEOUT_MS / 1000}s` : 'Gate API unreachable';
    console.warn(`[gate] ${who} ${control} ${gateId} failed: ${timedOut ? 'timeout' : err.message}`);
    recordGate(gateId, { control, by: who, ok: false, state: null, message });
    res.status(timedOut ? 504 : 502).json({ success: false, message });
  }
});

app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'Not found' });
});

app.use(express.static(join(__dirname, 'dist')));

app.use((req, res) => {
  res.sendFile(join(__dirname, 'dist', 'index.html'));
});

const server = createServer(app);

const wss = new WebSocketServer({ noServer: true });

function rejectUpgrade(socket, status, text) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});

  const url = new URL(req.url || '/', 'http://localhost');
  const match = url.pathname.match(/^\/ws\/stream\/([^/]+)$/);
  if (!match) return rejectUpgrade(socket, 404, 'Not Found');

  const token = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
  const session = getSession(token);
  if (!session) return rejectUpgrade(socket, 401, 'Unauthorized');

  const id = decodeURIComponent(match[1]);
  let stream = streams.get(id);
  if (!stream) {
    const camera = findCameraByStreamId(id);
    if (!camera) return rejectUpgrade(socket, 404, 'Not Found');
    stream = ensureStream(camera);
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    if (stream.stopped) {
      ws.close(1001, 'stream stopped');
      return;
    }
    ws.isAlive = true;
    ws.token = token;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});
    ws.on('close', () => stream.clients.delete(ws));
    stream.clients.add(ws);
    stream.lastClientAt = Date.now();
    touchSession(session);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n ALPR App with RTSP Streaming`);
  console.log(`   Web App: http://0.0.0.0:${PORT}`);
  console.log(`   Data dir: ${DATA_DIR}`);
  console.log(`   WebSocket streams: ws://host/ws/stream/<id> (session token as subprotocol)\n`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, shutting down...`);
  clearInterval(sweepTimer);
  for (const id of [...streams.keys()]) stopStream(id, 'server shutdown');
  sessionsDirty = true;
  persistSessions();
  server.close();
  setTimeout(() => process.exit(0), 1000);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
