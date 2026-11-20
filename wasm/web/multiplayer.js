// Sol Rally room client + WASM bridge.
//
// The room UI lives in the in-game STK GUI (main menu -> Online Multiplayer),
// not on the landing page. JavaScript owns the Cloudflare socket and exposes
// a pollable snapshot that the C++ GUI screen copies once per frame:
//   globalThis.__stkMpUiVersion / __stkMpUiBlob
//
// Race bridge shared globals:
//   globalThis.__stkMpStart  = {track, laps}   -> consumed by MultiplayerBridge
//   globalThis.__stkMpBuf    = flat float array of remote kart states
//   globalThis.solrallyMp.publishLocalState() -> called by C++ each frame
//
// State group layout (12 floats, must match multiplayer_bridge.cpp):
//   [server_id, px,py,pz, qx,qy,qz,qw, vx,vy,vz, lap]

let workerUrl = '';
const handlers = new Map();
let socket = null;
let playerId = 0;
let roomConfig = null;

export function configureMultiplayer(url) {
  workerUrl = String(url || '').replace(/\/$/, '');
}

export function on(event, callback) {
  if (!handlers.has(event)) handlers.set(event, []);
  handlers.get(event).push(callback);
}

function emit(event, payload) {
  for (const cb of handlers.get(event) || []) {
    try { cb(payload); } catch (e) { console.error('multiplayer handler failed', event, e); }
  }
}

function api(path, options) {
  if (!workerUrl) throw new Error('multiplayer Worker URL is not configured');
  return fetch(workerUrl + path, options).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  });
}

// ---- C++ <-> JS UI bridge -------------------------------------------------

globalThis.__stkMpStart = null;
globalThis.__stkMpBuf = [];

let uiVersion = 0;
globalThis.__stkMpUiVersion = 0;
globalThis.__stkMpUiBlob = '';

let uiStatus = 'Enter a name, then Create or Join a room.';
let uiCode = '';
let uiTrack = 'ravenbridge_mansion';
let uiQuality = 'low';
let uiLaps = 3;
let uiInRoom = false;
let uiIsHost = false;
let uiRoster = [];

function pageQuality() {
  const el = document.getElementById('quality_select');
  return (el && el.value) || 'low';
}

function publishUi() {
  const lines = [
    uiStatus,
    uiCode,
    uiTrack,
    uiQuality,
    String(uiLaps),
    uiInRoom ? '1' : '0',
    uiIsHost ? '1' : '0',
  ];
  for (const p of uiRoster) {
    lines.push([p.id, p.name, p.isHost ? 'HOST' : '', p.ready ? 'READY' : ''].join('|'));
  }
  globalThis.__stkMpUiBlob = lines.join('\n');
  globalThis.__stkMpUiVersion = ++uiVersion;
}

function say(text) {
  uiStatus = String(text || '');
  publishUi();
}

function decode(ptr) {
  let end = ptr;
  while (HEAPU8[end] !== 0) end++;
  return new TextDecoder().decode(HEAPU8.subarray(ptr, end));
}

globalThis.solrallyMp = {
  // HEAPU8 is a global in the classic Emscripten script; EM_ASM hands C++ string
  // pointers here as integers.
  readCString: decode,

  // Called from C++ (World update, ~30 Hz) with the local kart's pose.
  publishLocalState(px, py, pz, qx, qy, qz, qw, vx, vy, vz, lap) {
    sendState([px, py, pz], [qx, qy, qz, qw], [vx, vy, vz], lap, -1);
  },

  // Called from the in-game room screen.
  uiCreate(name, maxPlayers, track, quality, laps) {
    uiQuality = String(quality || pageQuality());
    say('Creating room...');
    createRoom({
      host: String(name || 'HOST'),
      maxPlayers: Number(maxPlayers) || 5,
      track: String(track || 'ravenbridge_mansion'),
      quality: uiQuality,
      laps: Number(laps) || 3,
    }).catch((e) => say('Create failed: ' + e.message));
  },

  uiJoin(code, name, quality) {
    const c = String(code || '').trim().toUpperCase();
    if (!c) { say('Enter a room code first.'); return; }
    uiQuality = String(quality || pageQuality());
    say('Joining ' + c + '...');
    roomInfo(c).then((info) => {
      if (info.quality && info.quality !== uiQuality) {
        say('This room needs the ' + info.quality + ' texture pack. Match it on the room screen.');
        return;
      }
      uiTrack = info.track || uiTrack;
      uiLaps = Number(info.laps) || uiLaps;
      connect({ code: c, name: String(name || 'RACER'), quality: uiQuality });
    }).catch((e) => say('Join failed: ' + e.message));
  },

  uiSetReady() {
    if (!setReady(true)) say('Join a room before readying up.');
  },

  uiStartRace() {
    if (!startRace()) say('Only the host can start the race.');
  },

  uiLeaveRoom() {
    doLeave();
    say('Left room.');
  },
};

function queueRemoteState(message) {
  const buf = globalThis.__stkMpBuf;
  const p = message.p || [0, 0, 0];
  const r = message.r || [0, 0, 0, 1];
  const v = message.v || [0, 0, 0];
  buf.push(
    message.from | 0,
    p[0] || 0, p[1] || 0, p[2] || 0,
    r[0] || 0, r[1] || 0, r[2] || 0, r[3] == null ? 1 : r[3],
    v[0] || 0, v[1] || 0, v[2] || 0,
    message.lap | 0
  );
}

// ---- Room API -------------------------------------------------------------

export async function createRoom({ host, maxPlayers = 5, track = 'any', quality = 'low', laps = 3 }) {
  const data = await api('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, maxPlayers, track, quality, laps }),
  });
  connect({ code: data.code, name: host, quality, token: data.hostToken });
  return data;
}

export async function roomInfo(code) {
  return api('/api/rooms/' + encodeURIComponent(code));
}

export function connect({ code, name, quality, token = '' }) {
  if (socket) socket.close();
  const query = new URLSearchParams({ code, name, quality, token });
  const url = workerUrl.replace(/^http/, 'ws') + '/ws?' + query;
  socket = new WebSocket(url);

  socket.onopen = () => emit('open');
  socket.onmessage = (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    switch (message.t) {
      case 'welcome':
        playerId = message.you;
        roomConfig = message.room;
        uiCode = message.room.code || code;
        uiTrack = message.room.track || uiTrack;
        uiLaps = Number(message.room.laps) || uiLaps;
        uiQuality = message.room.quality || uiQuality;
        uiInRoom = true;
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        say('In room ' + uiCode + '. Share the code with friends.');
        emit('welcome', { you: playerId, room: roomConfig, players: message.players });
        emit('roster', message.players);
        break;
      case 'roster':
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        publishUi();
        emit('roster', message.players);
        break;
      case 'start':
        roomConfig = { ...(roomConfig || {}), ...message };
        // Hand the race parameters to the C++ bridge. C++ polls this every
        // frame and launches the race from wherever the player currently is.
        globalThis.__stkMpStart = { track: message.track, laps: message.laps };
        globalThis.__stkMpBuf.length = 0;
        uiStatus = 'Race starting: ' + message.track + ', ' + message.laps + ' laps.';
        publishUi();
        emit('start', message);
        break;
      case 'state':
        queueRemoteState(message);
        emit('state', message);
        break;
      case 'lap':
        uiStatus = 'Lap ' + message.lap + ' completed.';
        publishUi();
        emit('lap', message);
        break;
      case 'results':
        uiStatus = 'Race finished.';
        publishUi();
        emit('results', message.results);
        break;
      case 'error':
        say(message.message || message.error || 'Room error');
        emit('error', message);
        break;
    }
  };
  socket.onclose = (event) => {
    uiInRoom = false;
    uiIsHost = false;
    uiRoster = [];
    say(event.reason ? 'Disconnected: ' + event.reason : 'Disconnected.');
    emit('close', { code: event.code, reason: event.reason });
  };
  socket.onerror = () => say('Room socket error');
  return socket;
}

function send(object) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(object));
    return true;
  }
  return false;
}

export function setReady(value = true) { return send({ t: 'ready', value }); }
export function startRace() { return send({ t: 'start' }); }

function doLeave() {
  send({ t: 'leave' });
  globalThis.__stkMpStart = null;
  globalThis.__stkMpBuf.length = 0;
  uiInRoom = false;
  uiIsHost = false;
  uiRoster = [];
  uiCode = '';
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  playerId = 0;
  roomConfig = null;
}

export function leaveRoom() { return doLeave(); }

export function sendState(p, r, v, lap, item = -1) {
  return send({ t: 'state', p, r, v, lap, item });
}

export function sendLap(lap, time) { return send({ t: 'lap', lap, time }); }
export function sendFinish(time) { return send({ t: 'finish', time }); }

export function getPlayerId() { return playerId; }
export function getRoomConfig() { return roomConfig; }
export function isConnected() { return !!socket && socket.readyState === WebSocket.OPEN; }

publishUi();
