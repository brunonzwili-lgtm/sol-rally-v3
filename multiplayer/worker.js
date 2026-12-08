// Sol Rally room server.
//
// One Durable Object instance per room code owns the roster, capacity, host
// rules, room lifecycle and race-state relay. A separate registry Durable
// Object keeps the active-room list durable across Worker isolates.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const MAX_STATE_BYTES = 512;
// Free-tier shaping: incoming WebSocket messages are the scarce resource
// (100k requests/day, 20 messages = 1 request). 80 ms accepts a 10 Hz client
// stream with network jitter; older clients that still send at 30 Hz are
// clamped here instead of being relayed at full rate.
const MIN_STATE_INTERVAL_MS = 80;
const MAX_MESSAGE_BYTES = 4096;
const MAX_ACTIVE_ROOMS = 40;
const ROOM_CREATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_ROOMS_PER_IP_WINDOW = 8;
const MAX_CHAT_MESSAGES_PER_WINDOW = 40;
const CHAT_WINDOW_MS = 5000;
const ALLOWED_CAPACITIES = [2, 4, 6, 8];
const ROOM_TTL_MS = 10 * 60 * 1000;
const RECONNECT_GRACE_MS = 15 * 1000;
const COUNTDOWN_MS = 3 * 1000;

const PHASE = {
  CREATED: 'CREATED',
  WAITING: 'WAITING',
  FULL: 'FULL',
  COUNTDOWN: 'COUNTDOWN',
  RACING: 'RACING',
  RESULTS: 'RESULTS',
  CLOSED: 'CLOSED',
};

const JOINABLE = [PHASE.CREATED, PHASE.WAITING, PHASE.FULL];

const ROOM_MODES = new Set(['race', 'lap_trial']);
const MAX_STAKE_USDC = 100;
const USDC_DECIMALS = 6;
const PAYOUT_BPS = [5000, 3000, 2000]; // 1st / 2nd / 3rd

// Karts are cosmetic and every kart is selectable. The room server only
// validates that a kart ident is present, never that it was purchased.

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function cleanString(value, max = 32) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function safeTrack(value) {
  const track = cleanString(value, 64);
  // Track id used by the game; keep it to a safe identifier. The game itself
  // still decides whether it owns the track before loading it.
  return /^[a-z0-9_-]{1,64}$/i.test(track) ? track : 'any';
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function validEvmAddress(value) {
  return /^0x[0-9a-fA-F]{40}$/.test(String(value || ''));
}

function clientIp(request) {
  return cleanString(
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For') ||
    'unknown', 64);
}

function registryStub(env) {
  return env.REGISTRY.get(env.REGISTRY.idFromName('rooms'));
}

async function admitRoom(env, ip) {
  const registry = registryStub(env);
  const res = await registry.fetch(new Request('https://registry/admit-room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip }),
  }));
  return res.json().catch(() => ({ ok: false, error: 'registry unavailable' }));
}

function phaseFor(count, max) {
  return count >= max ? PHASE.FULL : PHASE.WAITING;
}

function payoutPlan(stake, stakedPlayers, results) {
  if (!stake || !stakedPlayers.length) return null;
  const pot = stake * stakedPlayers.length;
  const byId = new Map(stakedPlayers.map((p) => [p.id, p]));
  const winners = results
    .filter((r) => byId.has(r.id))
    .slice(0, 3)
    .map((r) => {
      const p = byId.get(r.id);
      return {
        id: p.id,
        name: p.name,
        wallet: p.wallet,
        entry: 'staked',
      };
    });
  if (!winners.length) return { pot, winners: [], refunded: true };
  if (winners.length !== 3) {
    // The escrow settles exactly three staked places. Fewer finishers means
    // the room cannot settle automatically and should be cancelled/refunded.
    return { pot, stake, winners: [], incomplete: true };
  }
  const first = Math.floor((pot * PAYOUT_BPS[0]) / 10000);
  const second = Math.floor((pot * PAYOUT_BPS[1]) / 10000);
  return {
    pot,
    stake,
    unallocated: 0,
    winners: winners.map((w, i) => ({
      ...w,
      amount: i === 0 ? first : (i === 1 ? second : pot - first - second),
    })),
  };
}

function sortResults(mode, results) {
  const list = Array.isArray(results) ? results.slice() : [];
  if (mode === 'lap_trial') {
    list.sort((a, b) =>
      (Number(b.laps) || 0) - (Number(a.laps) || 0) ||
      (Number(b.progress) || 0) - (Number(a.progress) || 0) ||
      (Number(a.time) || 0) - (Number(b.time) || 0) ||
      (Number(a.id) || 0) - (Number(b.id) || 0));
  } else {
    list.sort((a, b) =>
      (Number(a.time) || 0) - (Number(b.time) || 0) ||
      (Number(a.id) || 0) - (Number(b.id) || 0));
  }
  return list;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    // Create a room. The host gets a code, a host capability token and a
    // per-player session token used to recover the seat after a disconnect.
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid JSON' }, 400);
      }

      const maxPlayers = ALLOWED_CAPACITIES.includes(Number(body.maxPlayers))
        ? Number(body.maxPlayers)
        : 4;
      const mode = ROOM_MODES.has(body.mode) ? body.mode : 'race';
      const stakeUsdc = body.stakeUsdc == null
        ? 0 : clampInt(body.stakeUsdc, 0, MAX_STAKE_USDC, 0);
      const stake = stakeUsdc * (10 ** USDC_DECIMALS);
      const timeTarget = mode === 'lap_trial'
        ? clampInt(body.timeTarget, 60, 900, 180) : 0;
      const config = {
        name: cleanString(body.name || body.host) || 'Room',
        host: cleanString(body.host || body.name) || 'HOST',
        public: body.public !== false,
        maxPlayers,
        track: safeTrack(body.track),
        quality: ['low', 'mid', 'high'].includes(body.quality) ? body.quality : 'low',
        laps: Math.min(9, Math.max(1, Number(body.laps) || 3)),
        autoStart: body.autoStart === true,
        hostKart: cleanString(body.kart, 64),
        hostEntry: body.entry === 'free' || !stake ? 'free' : 'staked',
        identity: cleanString(body.identity, 64),
        mode,
        timeTarget,
        stake,
        stakeUsdc,
        seed: Math.floor(Math.random() * 0xffffffff),
        created: Date.now(),
      };
      if (stake > 0 && config.hostEntry === 'staked' && !validEvmAddress(body.wallet)) {
        // The on-chain seat is paid from the host's Privy EVM wallet. Do not
        // reserve a staked seat that can never be funded.
        return json({ error: 'Connect an Arc wallet before creating a staked room.' }, 400);
      }

      // Admission control lives in the registry so concurrent creates cannot
      // race past the caps. This protects the free Durable Objects allotment
      // from a single visitor opening rooms in a loop.
      const admitted = await admitRoom(env, clientIp(request));
      if (!admitted.ok) {
        return json({ error: admitted.error || 'Rooms are full right now. Try again shortly.' }, 429);
      }

      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeCode();
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const reserved = await stub.fetch(new Request('https://room/reserve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config),
        }));
        if (!reserved.ok) continue;

        const hostToken = crypto.randomUUID();
        await stub.fetch(new Request('https://room/set-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code }),
        }));
        await stub.fetch(new Request('https://room/host-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hostToken }),
        }));
        const data = await reserved.json().catch(() => ({}));
        return json({ code, hostToken, session: data.session || '', config });
      }
      return json({ error: 'could not allocate a room code' }, 500);
    }

    // Durable active-room list for the Find Game screen.
    if (url.pathname === '/api/rooms' && request.method === 'GET') {
      const registry = env.REGISTRY.get(env.REGISTRY.idFromName('rooms'));
      const res = await registry.fetch('https://registry/list');
      return json(await res.json(), res.status);
    }

    // Lookup so the join screen can show track/quality before the socket opens.
    if (url.pathname.startsWith('/api/rooms/') && request.method === 'GET') {
      const code = url.pathname.split('/')[3];
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const res = await stub.fetch('https://room/info');
      return json(await res.json(), res.status);
    }

    // WebSocket upgrade. Room code, display name, quality, optional host token,
    // optional session token (reconnect) and optional stable identity are
    // forwarded to the Durable Object as headers.
    if (url.pathname === '/ws') {
      const code = cleanString(url.searchParams.get('code'), 8).toUpperCase();
      const name = cleanString(url.searchParams.get('name')) || 'RACER';
      const quality = url.searchParams.get('quality');
      const hostToken = cleanString(url.searchParams.get('token'), 64);
      const session = cleanString(url.searchParams.get('session'), 64);
      const identity = cleanString(url.searchParams.get('identity'), 64);
      const wallet = cleanString(url.searchParams.get('wallet'), 64);
      const entry = url.searchParams.get('entry') === 'staked' ? 'staked' : 'free';
      if (!/^[A-Z2-9]{5}$/.test(code)) return json({ error: 'invalid room code' }, 400);

      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const headers = new Headers(request.headers);
      headers.set('X-Room-Code', code);
      headers.set('X-Player-Name', name);
      headers.set('X-Player-Quality', quality || '');
      headers.set('X-Host-Token', hostToken);
      headers.set('X-Player-Session', session);
      headers.set('X-Player-Identity', identity);
      headers.set('X-Player-Wallet', wallet);
      headers.set('X-Player-Entry', entry);
      return stub.fetch(new Request('https://room/websocket', {
        method: 'GET',
        headers,
      }));
    }

    return json({ error: 'not found' }, 404);
  },
};

// The registry is a tiny Durable Object so the room list survives Worker
// restarts and is updated by room Durable Objects on every state change.
export class RoomRegistry {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/list') {
      const rooms = await this.state.storage.get('rooms') || {};
      const now = Date.now();
      const list = Object.values(rooms).filter((r) =>
        r.public !== false && JOINABLE.includes(r.phase || PHASE.WAITING) &&
        now - (r.updated || 0) < ROOM_TTL_MS);
      list.sort((a, b) => (b.updated || 0) - (a.updated || 0));
      return json({ rooms: list });
    }

    if (path === '/sync' && request.method === 'POST') {
      const room = await request.json();
      if (!room || !room.code) return json({ error: 'missing code' }, 400);
      const rooms = await this.state.storage.get('rooms') || {};
      rooms[room.code] = room;
      await this.state.storage.put('rooms', rooms);
      return json({ ok: true });
    }

    if (path === '/admit-room' && request.method === 'POST') {
      const { ip } = await request.json().catch(() => ({}));
      const now = Date.now();
      const rooms = await this.state.storage.get('rooms') || {};
      let active = 0;
      for (const room of Object.values(rooms)) {
        if (room && now - (room.updated || 0) < ROOM_TTL_MS) active++;
      }
      if (active >= MAX_ACTIVE_ROOMS) {
        return json({ ok: false, error: 'All rooms are busy right now. Try again in a few minutes.' }, 429);
      }

      // Rolling per-IP creation window. Deliberately generous for real
      // players, tight enough that one client cannot fill the room table.
      const limits = await this.state.storage.get('createLimits') || {};
      const key = cleanString(ip, 64) || 'unknown';
      const hits = (limits[key] || []).filter((t) => now - t < ROOM_CREATE_WINDOW_MS);
      if (hits.length >= MAX_ROOMS_PER_IP_WINDOW) {
        return json({ ok: false, error: 'You have created several rooms recently. Try again later.' }, 429);
      }
      hits.push(now);
      limits[key] = hits;
      for (const other of Object.keys(limits)) {
        const kept = (limits[other] || []).filter((t) => now - t < ROOM_CREATE_WINDOW_MS);
        if (kept.length) limits[other] = kept;
        else delete limits[other];
      }
      await this.state.storage.put('createLimits', limits);
      return json({ ok: true, active });
    }

    if (path === '/remove' && request.method === 'POST') {
      const { code } = await request.json().catch(() => ({}));
      if (code) {
        const rooms = await this.state.storage.get('rooms') || {};
        delete rooms[code];
        await this.state.storage.put('rooms', rooms);
      }
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
  }
}

export class RoomDurableObject {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // ws -> { id, name, identity, wallet, quality, isHost, kart, ready, session,
    //         connected, disconnectedAt, lastState }
    this.sessions = new Map();
    this.config = null;
    this.hostToken = null;
    this.phase = PHASE.CREATED;
    this.results = [];
    this.settlement = null;
    this.nextId = 1;
    this.countdownEnds = 0;
    this.closed = false;

    state.blockConcurrencyWhile(async () => {
      this.config = (await state.storage.get('config')) || null;
      this.hostToken = (await state.storage.get('hostToken')) || null;
      this.phase = (await state.storage.get('phase')) || PHASE.CREATED;
      this.results = (await state.storage.get('results')) || [];
      this.settlement = (await state.storage.get('settlement')) || null;
      this.nextId = (await state.storage.get('nextId')) || 1;
      this.countdownEnds = (await state.storage.get('countdownEnds')) || 0;
      this.closed = (await state.storage.get('closed')) || false;
    });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;

    if (path === '/reserve' && request.method === 'POST') {
      if (this.config) return json({ error: 'taken' }, 409);
      const config = await request.json();
      this.config = config;
      this.phase = PHASE.CREATED;
      await this.persist();
      return json({ ok: true, session: crypto.randomUUID() });
    }

    if (path === '/set-code' && request.method === 'POST') {
      const { code } = await request.json();
      if (this.config) {
        this.config.code = code;
        await this.persist();
        await this.syncRegistry();
      }
      return json({ ok: true });
    }

    if (path === '/host-token' && request.method === 'POST') {
      const { hostToken } = await request.json();
      this.hostToken = hostToken;
      await this.persist();
      return json({ ok: true });
    }

    if (path === '/info') {
      if (!this.config || this.closed) return json({ error: 'room not found' }, 404);
      const players = this.roster();
      return json({
        code: this.config.code || '',
        name: this.config.name || this.config.host,
        host: this.config.host,
        public: this.config.public !== false,
        maxPlayers: this.config.maxPlayers,
        track: this.config.track,
        quality: this.config.quality,
        laps: this.config.laps,
        mode: this.config.mode || 'race',
        timeTarget: this.config.timeTarget || 0,
        stake: this.config.stake || 0,
        stakeUsdc: this.config.stakeUsdc || 0,
        autoStart: this.config.autoStart === true,
        phase: this.phase,
        started: this.phase !== PHASE.WAITING && this.phase !== PHASE.FULL,
        players,
        seats: players.length,
        results: this.results,
        settlement: this.settlement,
      });
    }

    if (path === '/websocket') {
      if (!this.config || this.closed) return json({ error: 'room not found' }, 404);
      if (!JOINABLE.includes(this.phase)) {
        return json({ error: 'room is no longer accepting players' }, 409);
      }

      const name = request.headers.get('X-Player-Name') || 'RACER';
      const quality = request.headers.get('X-Player-Quality') || '';
      const token = request.headers.get('X-Host-Token') || '';
      const session = request.headers.get('X-Player-Session') || '';
      const identity = cleanString(request.headers.get('X-Player-Identity'), 64);
      const wallet = cleanString(request.headers.get('X-Player-Wallet'), 64);
      const roomStake = Number(this.config.stake) || 0;
      const wantsStaked = roomStake > 0 &&
        request.headers.get('X-Player-Entry') === 'staked';
      if (wantsStaked && !validEvmAddress(wallet)) {
        return json({ error: 'Connect an Arc wallet to take a staked seat.' }, 409);
      }
      const entry = wantsStaked ? 'staked' : 'free';
      // The host capability token is a secret only the creator holds, so a
      // host can claim the seat even if a guest connected during the stake
      // transaction. Once claimed, the token is cleared.
      const claimingHost = !!token && token === this.hostToken;
      if (this.phase === PHASE.CREATED && !claimingHost) {
        return json({ error: 'room is not ready yet' }, 409);
      }
      if (quality && quality !== this.config.quality) {
        return json({ error: `this room requires the ${this.config.quality} pack` }, 409);
      }
      // Session token restores the exact seat (including host rights) after a
      // network drop. Otherwise an identity can only occupy one seat.
      let player = session && [...this.sessions.values()].find((p) => p.session === session);
      if (!player) {
        // Count disconnected players inside the grace window as occupying a
        // seat, so a reconnect cannot be crowded out by a new join.
        if (this.sessions.size >= this.config.maxPlayers) {
          return json({ error: 'room is full' }, 409);
        }
        if (identity && [...this.sessions.values()].some(
          (p) => p.identity && p.identity === identity && p.connected)) {
          return json({ error: 'already in this room' }, 409);
        }
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      server.addEventListener('message', (event) => this.webSocketMessage(server, event.data));
      server.addEventListener('close', () => this.webSocketClose(server));
      server.addEventListener('error', () => this.webSocketClose(server));

      if (player) {
        // Reconnect: reuse id, seat and host flag; clear the disconnect timer.
        player.ws = server;
        player.connected = true;
        player.disconnectedAt = 0;
        if (wallet) player.wallet = wallet;
        player.entry = entry;
      } else {
        player = {
          id: this.nextId++,
          name,
          identity,
          wallet,
          entry,
          quality: quality || this.config.quality,
          isHost: claimingHost || (!this.hostToken && this.sessions.size === 0),
          kart: claimingHost ? this.config.hostKart || '' : '',
          ready: false,
          laps: 0,
          progress: 0,
          session: crypto.randomUUID(),
          connected: true,
          disconnectedAt: 0,
          lastState: 0,
        };
        this.sessions.set(server, player);
        if (claimingHost) {
          this.hostToken = null;
          await this.state.storage.put('hostToken', null);
        }
      }
      this.sessions.set(server, player);
      if (JOINABLE.includes(this.phase)) {
        this.phase = phaseFor(this.sessions.size, this.config.maxPlayers);
      }
      await this.persist();
      await this.syncRegistry();
      await this.resetIdleAlarm();
      await this.scheduleGraceAlarm();

      const code = this.config.code || cleanString(request.headers.get('X-Room-Code'), 8).toUpperCase();
      server.send(JSON.stringify({
        t: 'welcome',
        you: player.id,
        session: player.session,
        room: this.roomView(code),
        players: this.roster(),
      }));
      this.broadcast({ t: 'roster', players: this.roster() });
      return new Response(null, { status: 101, webSocket: client });
    }

    return json({ error: 'not found' }, 404);
  }

  connectedCount() {
    let n = 0;
    for (const p of this.sessions.values()) if (p.connected) n++;
    return n;
  }

  roster() {
    return [...this.sessions.values()].map((p) => ({
      id: p.id,
      name: p.name,
      quality: p.quality,
      isHost: p.isHost,
      kart: p.kart || '',
      ready: !!p.ready,
      entry: p.entry || 'free',
      laps: Number(p.laps) || 0,
      progress: Number(p.progress) || 0,
      connected: !!p.connected,
    }));
  }

  roomView(code = this.config && this.config.code) {
    return {
      ...this.config,
      code: code || '',
      phase: this.phase,
      seats: this.sessions.size,
      connected: this.connectedCount(),
      updated: Date.now(),
      settlement: this.settlement,
      results: this.results,
    };
  }

  async persist() {
    await this.state.storage.put({
      config: this.config,
      hostToken: this.hostToken,
      phase: this.phase,
      results: this.results,
      settlement: this.settlement,
      nextId: this.nextId,
      countdownEnds: this.countdownEnds,
      closed: this.closed,
    });
  }

  async syncRegistry() {
    if (!this.config || !this.config.code || this.closed) return;
    const registry = this.env.REGISTRY.get(this.env.REGISTRY.idFromName('rooms'));
    const room = this.roomView();
    await registry.fetch(new Request('https://registry/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: room.code,
        name: room.name || room.host,
        host: room.host,
        public: room.public !== false,
        track: room.track,
        quality: room.quality,
        laps: room.laps,
        mode: room.mode,
        timeTarget: room.timeTarget,
        stake: room.stake,
        stakeUsdc: room.stakeUsdc,
        maxPlayers: room.maxPlayers,
        players: room.connected,
        seats: room.seats,
        phase: room.phase,
        updated: room.updated,
      }),
    }));
  }

  async removeFromRegistry() {
    const registry = this.env.REGISTRY.get(this.env.REGISTRY.idFromName('rooms'));
    await registry.fetch(new Request('https://registry/remove', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: this.config && this.config.code }),
    }));
  }

  broadcast(message, exceptWs = null) {
    const text = JSON.stringify(message);
    for (const [ws] of this.sessions) {
      if (ws === exceptWs) continue;
      try {
        ws.send(text);
      } catch {
        // Dead sockets are cleaned up by webSocketClose.
      }
    }
  }

  error(ws, message) {
    if (ws) {
      try { ws.send(JSON.stringify({ t: 'error', message })); } catch { /* closed */ }
    }
  }

  allConnected() {
    return [...this.sessions.values()].filter((p) => p.connected);
  }

  canStart() {
    const players = this.allConnected();
    const staked = players.filter((p) => p.entry === 'staked');
    const stakedOk = !(Number(this.config && this.config.stake) > 0) || staked.length >= 3;
    return players.length >= 2 &&
      stakedOk &&
      players.every((p) => p.ready && p.kart &&
        (p.entry !== 'staked' || validEvmAddress(p.wallet))) &&
      !!this.config && !!this.config.track && this.config.track !== 'any' &&
      [PHASE.WAITING, PHASE.FULL].includes(this.phase);
  }

  async startCountdown() {
    if (!this.canStart()) {
      const need = Number(this.config && this.config.stake) > 0
        ? 'Need 3 staked seats and 2+ players, all ready, with karts and a valid track.'
        : 'Need 2+ players, all ready, all with karts and a valid track.';
      this.broadcast({ t: 'error', message: need });
      return;
    }
    this.phase = PHASE.COUNTDOWN;
    this.countdownEnds = Date.now() + COUNTDOWN_MS;
    await this.persist();
    await this.syncRegistry();
    this.broadcast({
      t: 'countdown',
      seconds: COUNTDOWN_MS / 1000,
      endsAt: this.countdownEnds,
      track: this.config.track,
      laps: this.config.laps,
      mode: this.config.mode || 'race',
      timeTarget: this.config.timeTarget || 0,
      stake: this.config.stake || 0,
    });
    await this.state.storage.setAlarm(this.countdownEnds);
  }

  async beginRace() {
    if (this.phase !== PHASE.COUNTDOWN) return;
    if (this.connectedCount() < 2) {
      this.phase = PHASE.WAITING;
      this.countdownEnds = 0;
      await this.persist();
      await this.syncRegistry();
      this.broadcast({ t: 'phase', phase: this.phase });
      return;
    }
    this.phase = PHASE.RACING;
    this.countdownEnds = 0;
    this.results = [];
    this.settlement = null;
    for (const p of this.sessions.values()) {
      p.laps = 0;
      p.progress = 0;
    }
    await this.persist();
    await this.syncRegistry();
    // Keep the legacy `start` message so the existing race bridge is unchanged.
    this.broadcast({
      t: 'start',
      track: this.config.track,
      quality: this.config.quality,
      laps: this.config.laps,
      seed: this.config.seed,
      phase: this.phase,
      mode: this.config.mode || 'race',
      timeTarget: this.config.timeTarget || 0,
      stake: this.config.stake || 0,
      players: this.roster(),
    });
    // Keep the idle/cleanup alarms alive once the countdown alarm is consumed.
    await this.resetIdleAlarm();
    await this.scheduleGraceAlarm();
  }

  async finishRace(results) {
    if (this.phase !== PHASE.RACING) return;
    this.phase = PHASE.RESULTS;
    this.results = sortResults(this.config.mode, results).slice(0, 8);
    const staked = [...this.sessions.values()].filter((p) =>
      p.entry === 'staked' && validEvmAddress(p.wallet));
    this.settlement = payoutPlan(Number(this.config.stake) || 0, staked,
      this.results.filter((r) => r.entry === 'staked'));
    await this.persist();
    await this.syncRegistry();
    this.broadcast({
      t: 'results',
      results: this.results,
      settlement: this.settlement,
      phase: this.phase,
      mode: this.config.mode || 'race',
    });
  }

  async resetToLobby() {
    this.phase = PHASE.WAITING;
    this.countdownEnds = 0;
    this.results = [];
    this.settlement = null;
    for (const p of this.sessions.values()) {
      p.ready = false;
      p.laps = 0;
      p.progress = 0;
    }
    await this.persist();
    await this.syncRegistry();
    this.broadcast({ t: 'rematch', players: this.roster(), phase: this.phase });
  }

  async closeRoom() {
    this.phase = PHASE.CLOSED;
    this.closed = true;
    await this.persist();
    await this.removeFromRegistry();
    this.broadcast({ t: 'close', reason: 'room closed' });
    for (const [ws] of this.sessions) {
      try { ws.close(1000, 'room closed'); } catch { /* already gone */ }
    }
    this.sessions.clear();
    await this.state.storage.deleteAlarm();
  }

  async resetIdleAlarm() {
    await this.state.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  // Make sure the earliest pending disconnect deadline is checked, even if a
  // later join or leave pushed the idle alarm out to the full TTL.
  async scheduleGraceAlarm() {
    const due = Date.now() + RECONNECT_GRACE_MS;
    const existing = await this.state.storage.getAlarm();
    if (!existing || due < existing) await this.state.storage.setAlarm(due);
  }

  async alarm() {
    const now = Date.now();
    if (this.phase === PHASE.COUNTDOWN && this.countdownEnds && now >= this.countdownEnds) {
      await this.beginRace();
      return;
    }
    if (this.connectedCount() === 0) {
      await this.closeRoom();
      return;
    }
    // Transfer host rights after a short reconnection window.
    for (const p of this.sessions.values()) {
      if (p.connected || !p.disconnectedAt || now - p.disconnectedAt < RECONNECT_GRACE_MS) continue;
      const replacement = this.allConnected()[0];
      if (p.isHost && replacement) {
        p.isHost = false;
        replacement.isHost = true;
      } else if (!replacement) {
        await this.closeRoom();
        return;
      }
      this.sessions = new Map([...this.sessions].filter(([, v]) => v !== p));
      if (JOINABLE.includes(this.phase)) {
        this.phase = phaseFor(this.sessions.size, this.config.maxPlayers);
      }
      await this.persist();
      await this.syncRegistry();
      this.broadcast({ t: 'roster', players: this.roster() });
      if ([...this.sessions.values()].some((v) => !v.connected)) await this.scheduleGraceAlarm();
    }
    await this.resetIdleAlarm();
    if ([...this.sessions.values()].some((v) => !v.connected)) await this.scheduleGraceAlarm();
  }

  async webSocketMessage(ws, message) {
    const player = this.sessions.get(ws);
    if (!player || !player.connected) return;

    // A single oversized frame is never legitimate; drop it before parsing.
    if (typeof message === 'string' && message.length > MAX_MESSAGE_BYTES) return;

    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }
    if (!data || typeof data.t !== 'string') return;

    // State updates already have their own interval. Everything else is a
    // lobby action and should be rare, so a simple window stops a client from
    // spending the room's request budget on repeated ready/kart/start spam.
    if (data.t !== 'state') {
      const now = Date.now();
      if (now - (player.msgWindowStart || 0) > CHAT_WINDOW_MS) {
        player.msgWindowStart = now;
        player.msgCount = 0;
      }
      player.msgCount = (player.msgCount || 0) + 1;
      if (player.msgCount > MAX_CHAT_MESSAGES_PER_WINDOW) {
        this.error(ws, 'Slow down a moment.');
        return;
      }
    }

    switch (data.t) {
      case 'kart': {
        if (![PHASE.WAITING, PHASE.FULL].includes(this.phase)) {
          this.error(ws, 'Karts are locked after the race starts.');
          break;
        }
        const kart = cleanString(data.kart, 64);
        if (!kart) break;
        const wallet = cleanString(data.wallet, 64) || player.wallet || '';
        player.wallet = wallet;
        player.kart = kart;
        if (player.isHost) {
          this.config.hostKart = kart;
          await this.persist();
        }
        this.broadcast({ t: 'roster', players: this.roster() });
        if (this.config.autoStart && this.canStart()) await this.startCountdown();
        break;
      }

      case 'track': {
        if (!player.isHost || ![PHASE.WAITING, PHASE.FULL].includes(this.phase)) {
          this.error(ws, 'Only the host can change the track before the race.');
          break;
        }
        const track = safeTrack(data.track);
        if (track === 'any') break;
        this.config.track = track;
        this.config.laps = Math.min(9, Math.max(1, Number(data.laps) || this.config.laps));
        await this.persist();
        await this.syncRegistry();
        this.broadcast({ t: 'room', room: this.roomView() });
        break;
      }

      case 'ready': {
        if (![PHASE.WAITING, PHASE.FULL].includes(this.phase)) break;
        player.ready = !!data.value;
        this.broadcast({ t: 'roster', players: this.roster() });
        if (this.config.autoStart && this.canStart()) await this.startCountdown();
        break;
      }

      case 'start': {
        if (!player.isHost) {
          this.error(ws, 'Only the host can start the race.');
          break;
        }
        await this.startCountdown();
        break;
      }

      case 'rematch': {
        if (!player.isHost || this.phase !== PHASE.RESULTS) {
          this.error(ws, 'Only the host can start a rematch after results.');
          break;
        }
        await this.resetToLobby();
        break;
      }

      case 'close': {
        if (!player.isHost) {
          this.error(ws, 'Only the host can close the room.');
          break;
        }
        await this.closeRoom();
        break;
      }

      case 'state': {
        if (this.phase !== PHASE.RACING || typeof message !== 'string' || message.length > MAX_STATE_BYTES) break;
        const now = Date.now();
        if (now - player.lastState < MIN_STATE_INTERVAL_MS) break;
        player.lastState = now;
        player.laps = Math.max(player.laps || 0, Number(data.lap) || 0);
        this.broadcast({
          t: 'state',
          from: player.id,
          p: data.p,
          r: data.r,
          v: data.v,
          lap: data.lap,
          item: data.item,
        }, ws);
        break;
      }

      case 'lap': {
        if (this.phase !== PHASE.RACING) break;
        const lap = Math.max(1, Number(data.lap) || 1);
        player.laps = Math.max(player.laps || 0, lap);
        this.broadcast({
          t: 'lap',
          from: player.id,
          name: player.name,
          time: Number(data.time) || 0,
          lap,
        });
        this.broadcast({ t: 'roster', players: this.roster() });
        break;
      }

      case 'finish': {
        if (this.phase !== PHASE.RACING || this.results.some((r) => r.id === player.id)) break;
        const time = Number(data.time);
        if (!Number.isFinite(time) || time < 0) break;
        const laps = Math.max(0, Number(data.laps) || player.laps || 0);
        const progress = Number(data.progress) || 0;
        player.laps = laps;
        player.progress = progress;
        this.results.push({
          id: player.id,
          name: player.name,
          time,
          laps,
          progress,
          entry: player.entry || 'free',
        });
        this.results = sortResults(this.config.mode, this.results);
        await this.persist();
        this.broadcast({ t: 'results', results: this.results, phase: this.phase, mode: this.config.mode || 'race' });
        // All connected players have reported a time: move to RESULTS.
        if (this.results.length >= this.allConnected().length) await this.finishRace(this.results);
        break;
      }

      case 'leave':
        ws.close(1000, 'left room');
        break;
    }
  }

  async webSocketClose(ws) {
    const player = this.sessions.get(ws);
    if (!player) return;
    player.ws = null;
    player.connected = false;
    player.disconnectedAt = Date.now();
    player.ready = false;

    if (this.phase === PHASE.COUNTDOWN && this.connectedCount() < 2) {
      await this.state.storage.deleteAlarm();
      this.phase = PHASE.WAITING;
      this.countdownEnds = 0;
    } else if (JOINABLE.includes(this.phase)) {
      this.phase = phaseFor(this.sessions.size, this.config.maxPlayers);
    }
    await this.persist();
    await this.syncRegistry();

    if (this.phase !== PHASE.RACING) {
      this.broadcast({ t: 'roster', players: this.roster() });
    }
    await this.resetIdleAlarm();
    // Close abandoned rooms / promote a new host after the reconnection
    // window instead of waiting out the full idle TTL.
    await this.scheduleGraceAlarm();
  }
}
