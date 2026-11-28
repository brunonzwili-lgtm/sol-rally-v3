// Sol Rally room client + WASM bridge.
//
// The multiplayer experience lives in the in-game STK GUI (main menu ->
// Online Multiplayer). JavaScript owns the Cloudflare socket and exposes a
// pollable snapshot that the C++ GUI screen copies once per frame:
//   globalThis.__stkMpUiVersion / __stkMpUiBlob
//   globalThis.__stkMpBrowserVersion / __stkMpBrowserBlob
//
// Race bridge shared globals:
//   globalThis.__stkMpStart  = {track, laps, kart} -> consumed by MultiplayerBridge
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
let lastConnect = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
globalThis.__stkMpMyKart = '';
globalThis.__stkMpResults = '';
globalThis.__stkMpSession = '';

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

let browserVersion = 0;
globalThis.__stkMpBrowserVersion = 0;
globalThis.__stkMpBrowserBlob = '';
let browserStatus = 'Loading open rooms...';
let browserRooms = [];
let browserRefreshTimer = null;

const JOINABLE_PHASES = ['CREATED', 'WAITING', 'FULL'];

// The server roster is authoritative for the kart each seat races with. Keep
// the JS mirror in sync so the C++ race handoff never starts with an empty
// (or stale) kart ident.
function syncLocalKart(players) {
  const own = (players || []).find((p) => p.id === playerId);
  const kart = own && own.kart;
  if (kart && kart !== globalThis.__stkMpMyKart) {
    globalThis.__stkMpMyKart = kart;
    publishUi();
  }
  return kart || globalThis.__stkMpMyKart || '';
}

function publishBrowser() {
  // Mirror the Worker's joinable-room filter so stale/closed rooms can never
  // be rendered by the in-game Active Rooms cards, even if a cached response
  // slips through.
  const visible = (browserRooms || []).filter((r) =>
    r.public !== false && JOINABLE_PHASES.includes(r.phase || 'WAITING'));
  const lines = [browserStatus];
  for (const r of visible) {
    lines.push([
      r.code || '',
      r.name || r.host || 'HOST',
      r.host || 'HOST',
      r.track || 'any',
      r.quality || 'low',
      String(r.players ?? r.seats ?? 0),
      String(r.maxPlayers || 4),
      String(r.laps || 3),
      r.phase || 'WAITING',
      r.public === false ? '0' : '1',
    ].join('|'));
  }
  globalThis.__stkMpBrowserBlob = lines.join('\n');
  globalThis.__stkMpBrowserVersion = ++browserVersion;
}

function refreshBrowserRooms(quiet) {
  return listRooms().catch(function (e) {
    browserStatus = 'Server list unavailable: ' + e.message;
    publishBrowser();
    // Callers are fire-and-forget bridge hooks; never surface an unhandled
    // rejection. The status line above is the user-facing error state.
    return [];
  });
}

function startBrowserAutoRefresh() {
  if (browserRefreshTimer) return;
  browserRefreshTimer = setInterval(function () {
    refreshBrowserRooms(true);
  }, 5000);
}

let uiStatus = 'Enter a name, then Create or Join a room.';
let uiCode = '';
let uiRoomName = '';
let uiHostName = '';
let uiTrack = 'ravenbridge_mansion';
let uiQuality = 'low';
let uiLaps = 3;
let uiPhase = 'CREATED';
let uiPublic = true;
let uiMaxPlayers = 4;
let uiSeats = 0;
let uiCountdownEnds = 0;
let uiInRoom = false;
let uiIsHost = false;
let uiRoster = [];

function pageQuality() {
  const el = document.getElementById('quality_select');
  return (el && el.value) || 'low';
}

function publishUi() {
  const lines = [
    uiStatus,                                   // 0
    uiCode,                                     // 1
    uiRoomName,                                 // 2
    uiHostName,                                 // 3
    uiTrack,                                    // 4
    uiQuality,                                  // 5
    String(uiLaps),                             // 6
    uiPhase,                                    // 7
    uiInRoom ? '1' : '0',                       // 8
    uiIsHost ? '1' : '0',                       // 9
    uiPublic ? '1' : '0',                       // 10
    String(uiMaxPlayers),                       // 11
    String(uiSeats),                            // 12
    String(uiCountdownEnds ? Math.max(0, Math.ceil((uiCountdownEnds - Date.now()) / 1000)) : 0), // 13
    globalThis.__stkMpResults || '',            // 14
  ];
  for (const p of uiRoster) {
    lines.push([
      p.id,
      p.name,
      p.isHost ? 'HOST' : '',
      p.ready ? 'READY' : '',
      p.kart || (p.id === playerId ? (globalThis.__stkMpMyKart || '') : ''),
      p.connected === false ? 'OFFLINE' : 'ONLINE',
    ].join('|'));
  }
  globalThis.__stkMpUiBlob = lines.join('\n');
  globalThis.__stkMpUiVersion = ++uiVersion;
}

function say(text) {
  uiStatus = String(text || '');
  publishUi();
}

function isSignedIn() {
  const api = globalThis.solrallyArkiv;
  return !!(api && typeof api.isSignedIn === 'function' && api.isSignedIn());
}

function displayName(fallback) {
  const api = globalThis.solrallyArkiv;
  const nick = api && typeof api.sessionNickname === 'function'
    ? api.sessionNickname() : '';
  return String(nick || fallback || 'RACER');
}

function requireSignedIn() {
  if (isSignedIn()) return true;
  say('Sign in with your Player Account to play online.');
  if (typeof globalThis.__solrallyShowAccountOverlay === 'function')
    globalThis.__solrallyShowAccountOverlay();
  return false;
}

function walletAddress() {
  const api = globalThis.__solrallyPrivy;
  if (api && typeof api.isSignedIn === 'function' && !api.isSignedIn()) return '';
  return api && typeof api.walletAddress === 'function'
    ? String(api.walletAddress() || '') : '';
}

function kartUnlocked(kart) {
  const api = globalThis.__solrallyKartAccess;
  return !!(kart && api && typeof api.allows === 'function' && api.allows(kart));
}

async function ensureKartUnlocked(kart) {
  if (kartUnlocked(kart)) return true;
  const api = globalThis.__solrallyKartAccess;
  if (!api || typeof api.refresh !== 'function') return false;
  try { await api.refresh(); } catch (e) { return false; }
  return kartUnlocked(kart);
}

function resetRoomState(status) {
  uiInRoom = false;
  uiIsHost = false;
  uiRoster = [];
  uiCode = '';
  uiPhase = 'CREATED';
  uiSeats = 0;
  uiCountdownEnds = 0;
  globalThis.__stkMpSession = '';
  globalThis.__stkMpResults = '';
  globalThis.__stkMpStart = null;
  globalThis.__stkMpBuf.length = 0;
  playerId = 0;
  roomConfig = null;
  say(status);
}

function decode(ptr) {
  let end = ptr;
  while (HEAPU8[end] !== 0) end++;
  // HEAPU8 is backed by SharedArrayBuffer when threads are enabled, and
  // TextDecoder refuses shared views. Copy into a normal Uint8Array first.
  const bytes = new Uint8Array(HEAPU8.subarray(ptr, end));
  return new TextDecoder().decode(bytes);
}

globalThis.solrallyMp = {
  // HEAPU8 is a global in the classic Emscripten script; EM_ASM hands C++ string
  // pointers here as integers.
  readCString: decode,

  // Called by the in-game kart picker before create/join and inside the lobby.
  setMyKart(kart) {
    const ident = String(kart || '');
    if (!ident) return false;
    if (!kartUnlocked(ident)) {
      globalThis.__stkMpMyKart = '';
      say('That kart is locked. Unlock it in the kart store first.');
      return false;
    }
    globalThis.__stkMpMyKart = ident;
    if (uiInRoom) send({ t: 'kart', kart: ident, wallet: walletAddress() });
    publishUi();
    return true;
  },

  // Find Game list.
  uiBrowse() {
    if (!requireSignedIn()) {
      browserStatus = 'Sign in with your Player Account to play online.';
      publishBrowser();
      return;
    }
    say('Enter a room code, create a room, or jump into an open race.');
    browserStatus = 'Loading open rooms...';
    publishBrowser();
    startBrowserAutoRefresh();
    refreshBrowserRooms(false);
  },

  uiQuickJoin(name, quality, identity) {
    const room = browserRooms.find((r) => JOINABLE_PHASES.includes(r.phase || 'WAITING') &&
      (r.players ?? r.seats ?? 0) < (r.maxPlayers || 4) && r.public !== false);
    if (!room) {
      browserStatus = 'No joinable public rooms right now.';
      publishBrowser();
      return;
    }
    uiJoinRoom(room.code, name || browserName(), quality || room.quality || 'low', identity || '');
  },

  uiJoinSelected(code, name, quality, identity) {
    const room = browserRooms.find((r) => r.code === String(code || '').toUpperCase());
    if (!room) return;
    if (!JOINABLE_PHASES.includes(room.phase || 'WAITING') ||
        (room.players ?? room.seats ?? 0) >= (room.maxPlayers || 4))
    {
      browserStatus = 'This room is full or no longer joinable.';
      publishBrowser();
      return;
    }
    uiJoinRoom(room.code, name || browserName(), quality || room.quality || 'low', identity || '');
  },

  // Called from C++ (World update, ~30 Hz) with the local kart's pose.
  publishLocalState(px, py, pz, qx, qy, qz, qw, vx, vy, vz, lap) {
    sendState([px, py, pz], [qx, qy, qz, qw], [vx, vy, vz], lap, -1);
  },

  // Full room configuration from the single in-game multiplayer screen.
  uiCreateRoom(name, roomName, isPublic, maxPlayers, track, quality, laps, autoStart, kart, identity) {
    if (!requireSignedIn()) return;
    const racer = displayName(name);
    const ident = String(kart || '');
    uiQuality = String(quality || pageQuality());
    say('Checking kart unlock...');
    ensureKartUnlocked(ident).then((unlocked) => {
      if (!unlocked) {
        say('That kart is locked. Unlock it in the kart store first.');
        return false;
      }
      const wallet = walletAddress();
      if (!wallet) {
        say('Open the kart store to create a Solana wallet first.');
        return false;
      }
      globalThis.__stkMpMyKart = ident;
      say('Creating room...');
      return createRoom({
        host: racer,
        name: String(roomName || racer || 'Room'),
        public: !!isPublic,
        maxPlayers: Number(maxPlayers) || 4,
        track: String(track || 'ravenbridge_mansion'),
        quality: uiQuality,
        laps: Number(laps) || 3,
        autoStart: !!autoStart,
        kart: ident,
        identity: String(identity || ''),
        wallet,
      });
    }).then((data) => {
      if (data) say('In room ' + data.code + '. Share the code with friends.');
    }).catch((e) => say('Create failed: ' + (e && e.message ? e.message : e)));
  },

  uiJoinRoom(code, name, quality, identity) {
    if (!requireSignedIn()) return;
    const c = String(code || '').trim().toUpperCase();
    if (!c) { say('Enter a room code first.'); return; }
    const racer = displayName(name);
    uiQuality = String(quality || pageQuality());
    say('Joining ' + c + '...');
    roomInfo(c).then((info) => {
      if (info.quality && info.quality !== uiQuality) {
        say('This room needs the ' + info.quality + ' texture pack. Match it before joining.');
        return;
      }
      if (info.phase && !JOINABLE_PHASES.includes(info.phase)) {
        say('This room is ' + info.phase + ' and cannot be joined.');
        return;
      }
      if ((info.players ?? info.seats ?? 0) >= (info.maxPlayers || 4)) {
        say('This room is full.');
        return;
      }
      uiTrack = info.track || uiTrack;
      uiLaps = Number(info.laps) || uiLaps;
      connect({ code: c, name: racer, quality: uiQuality,
                identity: String(identity || ''), wallet: walletAddress() });
    }).catch((e) => say('Join failed: ' + e.message));
  },

  // Legacy entry points used by the older room screens.
  uiCreate(name, maxPlayers, track, quality, laps) {
    globalThis.solrallyMp.uiCreateRoom(name, name, true, maxPlayers, track, quality, laps, false, '', '');
  },
  uiJoin(code, name, quality) {
    globalThis.solrallyMp.uiJoinRoom(code, name, quality, '');
  },

  uiSetReady() {
    if (!setReady(true)) say('Join a room before readying up.');
  },

  // Called by the race bridge when the local kart crosses the line. The DO
  // collects these and broadcasts sorted results to every player.
  uiLap(lap, time) { sendLap(lap, time); },
  uiFinish(time) { sendFinish(time); },

  uiSetTrack(track, laps) {
    if (!send({ t: 'track', track: String(track || ''), laps: Number(laps) || 0 }))
      say('Join a room before changing the track.');
  },

  uiStartRace() {
    if (!startRace()) say('Only the host can start the race.');
  },

  uiRematch() {
    if (!send({ t: 'rematch' })) say('Not connected to a room.');
  },

  uiCloseRoom() {
    if (!send({ t: 'close' })) say('Not connected to a room.');
  },

  uiLeaveRoom() {
    doLeave('Left room.');
  },

  uiCopyCode() {
    if (!uiCode) return;
    try { navigator.clipboard.writeText(uiCode); } catch (e) { /* clipboard blocked */ }
    say('Room code: ' + uiCode);
  },

  uiShareLink() {
    if (!uiCode) return;
    const link = location.origin + location.pathname + '?room=' + encodeURIComponent(uiCode);
    try { navigator.clipboard.writeText(link); } catch (e) { /* clipboard blocked */ }
    say('Invite link copied: ' + link);
  },
};

function browserName() {
  const el = document.getElementById('solrally_mp_name');
  return (el && el.value) || 'RACER';
}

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

export async function createRoom({ host, name, public: isPublic = true, maxPlayers = 4,
                                   track = 'any', quality = 'low', laps = 3,
                                   autoStart = false, kart = '', identity = '',
                                   wallet = '' }) {
  const data = await api('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, name, public: isPublic, maxPlayers, track, quality,
                           laps, autoStart, kart, identity, wallet }),
  });
  connect({ code: data.code, name: host, quality, token: data.hostToken,
            identity, kart, wallet });
  return data;
}

export async function roomInfo(code) {
  return api('/api/rooms/' + encodeURIComponent(code));
}

export async function listRooms() {
  const data = await api('/api/rooms');
  browserRooms = (Array.isArray(data.rooms) ? data.rooms : []).filter((r) =>
    r && r.public !== false && JOINABLE_PHASES.includes(r.phase || 'WAITING'));
  if (!browserRooms.length)
  {
    // A blank-but-present line makes the C++ browser poller clear the status
    // label; a completely empty blob is ignored by refreshBrowser().
    browserStatus = ' ';
  }
  else
  {
    const n = browserRooms.length;
    browserStatus = n + ' open room' + (n === 1 ? '' : 's');
  }
  publishBrowser();
  return browserRooms;
}

// A dropped socket restores the same seat with the session token returned in
// `welcome`. Give up after a few tries so a closed room cannot loop forever.
function scheduleReconnect(reason) {
  if (!lastConnect || !globalThis.__stkMpSession || reconnectAttempts >= 3) return;
  if (reason === 'room closed' || reason === 'left room') return;
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectAttempts++;
    connect({ ...lastConnect, session: globalThis.__stkMpSession, isReconnect: true });
  }, 800 * reconnectAttempts);
}

export function connect({ code, name, quality, token = '', identity = '', session = '',
                          kart = '', wallet = '', isReconnect = false }) {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (browserRefreshTimer) { clearInterval(browserRefreshTimer); browserRefreshTimer = null; }
  if (!isReconnect)
  {
    lastConnect = { code, name, quality, token, identity, kart, wallet };
    reconnectAttempts = 0;
  }
  if (socket) socket.close();
  const query = new URLSearchParams({ code, name, quality, token, identity, session,
                                      wallet: wallet || (lastConnect && lastConnect.wallet) || '' });
  const url = workerUrl.replace(/^http/, 'ws') + '/ws?' + query;
  const thisSocket = new WebSocket(url);
  socket = thisSocket;

  thisSocket.onopen = () => emit('open');
  thisSocket.onmessage = (event) => {
    if (socket !== thisSocket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    switch (message.t) {
      case 'welcome':
        playerId = message.you;
        roomConfig = message.room;
        globalThis.__stkMpSession = message.session || '';
        reconnectAttempts = 0;
        uiCode = message.room.code || code;
        uiRoomName = message.room.name || uiRoomName;
        uiHostName = message.room.host || uiHostName;
        uiPublic = message.room.public !== false;
        uiMaxPlayers = Number(message.room.maxPlayers) || 4;
        uiTrack = message.room.track || uiTrack;
        uiLaps = Number(message.room.laps) || uiLaps;
        uiQuality = message.room.quality || uiQuality;
        uiPhase = message.room.phase || 'WAITING';
        uiSeats = Number(message.room.seats || message.players.length);
        uiInRoom = true;
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        syncLocalKart(message.players);
        say('In room ' + uiCode + '. Share the code with friends.');
        if (globalThis.__stkMpMyKart)
          send({ t: 'kart', kart: globalThis.__stkMpMyKart, wallet: walletAddress() || lastConnect.wallet || '' });
        emit('welcome', { you: playerId, room: roomConfig, players: message.players });
        emit('roster', message.players);
        break;
      case 'roster':
        uiRoster = message.players || [];
        uiSeats = uiRoster.length;
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        syncLocalKart(message.players);
        publishUi();
        emit('roster', message.players);
        break;
      case 'room':
        roomConfig = { ...(roomConfig || {}), ...message.room };
        uiTrack = message.room.track || uiTrack;
        uiLaps = Number(message.room.laps) || uiLaps;
        publishUi();
        break;
      case 'countdown':
        uiPhase = 'COUNTDOWN';
        uiCountdownEnds = Number(message.endsAt) || Date.now() + 3000;
        uiTrack = message.track || uiTrack;
        uiLaps = Number(message.laps) || uiLaps;
        say('Race starts in ' + Math.ceil((uiCountdownEnds - Date.now()) / 1000) + '...');
        emit('countdown', message);
        break;
      case 'phase':
        uiPhase = message.phase || uiPhase;
        if (uiPhase !== 'COUNTDOWN') uiCountdownEnds = 0;
        publishUi();
        emit('phase', message.phase);
        break;
      case 'start':
        roomConfig = { ...(roomConfig || {}), ...message };
        uiPhase = message.phase || 'RACING';
        uiCountdownEnds = 0;
        // Hand the race parameters to the C++ bridge. C++ polls this every
        // frame and launches the race from wherever the player currently is.
        // The kart comes from the server roster so a guest who changed karts
        // in the lobby still starts with the kart they selected.
        const localKart = syncLocalKart(message.players || uiRoster);
        globalThis.__stkMpStart = { track: message.track, laps: message.laps,
                                    kart: localKart };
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
      case 'results': {
        uiPhase = message.phase || 'RESULTS';
        globalThis.__stkMpResults = (message.results || []).map((r) =>
          [r.id, r.name, r.time].join(':')).join(',');
        uiStatus = 'Race finished.';
        publishUi();
        emit('results', message.results);
        break;
      }
      case 'rematch':
        uiPhase = message.phase || 'WAITING';
        uiRoster = message.players || [];
        uiIsHost = uiRoster.some((p) => p.id === playerId && p.isHost);
        globalThis.__stkMpResults = '';
        globalThis.__stkMpStart = null;
        globalThis.__stkMpBuf.length = 0;
        say('Rematch lobby. Change karts and ready up.');
        emit('rematch', message);
        break;
      case 'close':
        resetRoomState('Room closed by the host.');
        emit('close', message);
        break;
      case 'error':
        say(message.message || message.error || 'Room error');
        emit('error', message);
        break;
    }
  };
  thisSocket.onclose = (event) => {
    if (socket !== thisSocket) return;
    if (!uiInRoom) return;
    const reason = event.reason || '';
    uiInRoom = false;
    uiIsHost = false;
    uiRoster = [];
    say(reason ? 'Disconnected: ' + reason : 'Disconnected.');
    emit('close', { code: event.code, reason });
    scheduleReconnect(reason);
  };
  thisSocket.onerror = () => {
    if (socket !== thisSocket) return;
    say('Room socket error');
    scheduleReconnect('');
  };
  return thisSocket;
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

function doLeave(status = 'Left room.') {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  send({ t: 'leave' });
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  lastConnect = null;
  reconnectAttempts = 0;
  resetRoomState(status);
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

// Refresh the countdown seconds shown in the GUI without a server message.
setInterval(() => { if (uiCountdownEnds) publishUi(); }, 1000);

publishUi();
publishBrowser();

// Invitation links (?room=CODE) prefill the code field in the game lobby.
const inviteCode = new URLSearchParams(location.search).get('room');
if (inviteCode) globalThis.__stkMpInviteCode = inviteCode.toUpperCase();
