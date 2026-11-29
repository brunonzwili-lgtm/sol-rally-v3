// Local-only Byte Arena adapter for Sol Rally.
//
// Byte drives this with HTTP state reads + discrete actions. Everything is
// deterministic, side-effect-free on state reads, idempotent per agent turn,
// and sticky after the race finishes. No staking, no payments, no live deploy.
//
//   node byte-arena/server.mjs                 # http://127.0.0.1:8787
//   node byte-arena/test.mjs                   # local end-to-end checks

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const HOST = process.env.BYTE_HOST || '127.0.0.1';
const PORT = Number(process.env.BYTE_PORT || 8787);

const LAP_METERS = 100;
const CORNERS = [
  'straight', 'left', 'straight', 'right',
  'straight', 'left', 'right', 'straight'
];

const worlds = new Map();
const agentsByRun = new Map();
const agentsByByteRun = new Map();

function id(prefix) {
  return prefix + '_' + randomUUID().replace(/-/g, '').slice(0, 12);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 64 * 1024) rejectBody(new Error('request body too large'));
    });
    req.on('end', () => {
      if (!data) return resolveBody({});
      try { resolveBody(JSON.parse(data)); }
      catch (_) { rejectBody(new Error('body must be JSON')); }
    });
    req.on('error', rejectBody);
  });
}

function json(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    ...extraHeaders
  });
  res.end(body);
}

function error(res, status, message) {
  json(res, status, { error: String(message || '') });
}

function standings(world) {
  return world.agents.slice().sort((a, b) => {
    if (b.progress !== a.progress) return b.progress - a.progress;
    if (a.turn !== b.turn) return a.turn - b.turn;
    return a.id.localeCompare(b.id);
  });
}

function pointsFor(world, agent, position) {
  return 100 + (world.laps - 1) * 20 + agent.boostCharges * 5 - (position - 1) * 15;
}

function settleRace(world) {
  world.phase = 'finished';
  world.finishedAt = Date.now();
  standings(world).forEach((agent, index) => {
    agent.position = index + 1;
    agent.points = pointsFor(world, agent, agent.position);
    agent.finished = true;
  });
}

function rosterFor(world) {
  return standings(world).map((agent) => ({
    agentId: agent.id,
    name: agent.name,
    position: agent.position || 0,
    progress: agent.progress,
    progressPercent: Math.round((agent.progress / (world.laps * LAP_METERS)) * 100),
    isYou: false,
    finished: !!agent.finished
  }));
}

function snapshot(agent, notice = '') {
  const world = worlds.get(agent.worldId);
  const roster = rosterFor(world);
  const row = roster.find((r) => r.agentId === agent.id);
  row.isYou = true;
  const isFinished = world.phase === 'finished';
  return {
    status: isFinished ? 'finished' : world.phase,
    world: {
      id: world.id,
      phase: world.phase,
      laps: world.laps,
      lapMeters: LAP_METERS,
      raceMeters: world.laps * LAP_METERS,
      pilotsToStart: world.pilotsToStart,
      pilotCount: world.agents.length,
      maxAgents: 6,
      boostBudget: world.boostBudget
    },
    run: { id: agent.id, byteRunId: agent.byteRunId || '' },
    agent: { id: agent.id, name: agent.name },
    agentId: agent.id,
    name: agent.name,
    isYou: true,
    turn: agent.turn,
    lap: Math.min(world.laps, Math.floor(agent.progress / LAP_METERS) + 1),
    progress: agent.progress,
    progressPercent: row.progressPercent,
    nextCorner: CORNERS[agent.turn % CORNERS.length],
    boostCharges: agent.boostCharges,
    position: agent.position || row.position,
    points: isFinished ? agent.points : pointsFor(world, agent, row.position),
    finished: !!agent.finished,
    roster,
    events: agent.events.slice(-3),
    notice: String(notice || '')
  };
}

function worldView(world) {
  return {
    status: world.phase === 'finished' ? 'finished' : world.phase,
    world: {
      id: world.id,
      phase: world.phase,
      laps: world.laps,
      raceMeters: world.laps * LAP_METERS,
      pilotsToStart: world.pilotsToStart,
      pilotCount: world.agents.length,
      boostBudget: world.boostBudget
    },
    roster: rosterFor(world),
    events: world.events.slice(-8)
  };
}

function idealLine(corner) {
  if (corner === 'left') return 'inside';
  if (corner === 'right') return 'outside';
  return 'middle';
}

function applyMove(agent, action, params) {
  const world = worlds.get(agent.worldId);
  if (world.phase === 'finished')
    return snapshot(agent, 'Race already finished; this move was ignored.');
  if (world.phase === 'lobby')
    return snapshot(agent, 'Waiting for pilots: ' + world.agents.length + '/' +
      world.pilotsToStart + ' on the grid.');
  if (world.phase === 'countdown') world.phase = 'racing';

  const corner = CORNERS[agent.turn % CORNERS.length];
  const correct = idealLine(corner);
  let gain = 0;
  let note = '';

  if (action === 'drive' || action === 'boost') {
    const line = String(params.line || '');
    if (!['inside', 'middle', 'outside'].includes(line))
      return snapshot(agent, 'Unknown line "' + line + '". Choose inside, middle or outside.');
    gain = line === correct ? 13 : line === 'middle' ? 10 : 7;
    if (action === 'boost') {
      if (agent.boostCharges <= 0)
        return snapshot(agent, 'No boost charges left; use drive instead.');
      agent.boostCharges -= 1;
      gain += line === correct ? 6 : 2;
      note = 'Boost on ' + corner + ' corner via ' + line + ' line: +' + gain + ' m.';
    } else {
      note = 'Drove ' + line + ' on ' + corner + ' corner: +' + gain + ' m.';
    }
  } else if (action === 'draft') {
    const target = String(params.target || '');
    const other = world.agents.find((a) => a.id === target && a.id !== agent.id);
    if (!other) {
      return snapshot(agent, 'Unknown draft target "' + target + '". Copy an agentId from roster.');
    }
    const gap = other.progress - agent.progress;
    if (gap > 0 && gap <= 30) {
      gain = 12;
      note = 'Slipstream behind ' + other.name + ': +' + gain + ' m.';
    } else {
      gain = 2;
      note = 'No slipstream: ' + other.name + ' is not 1-30 m ahead. +' + gain + ' m.';
    }
  } else if (action === 'wait') {
    gain = 0;
    note = 'Held position; waited one turn.';
  } else {
    return snapshot(agent, 'Unknown action "' + action + '".');
  }

  agent.turn += 1;
  agent.progress += gain;
  agent.events.push(note);
  world.events.push(agent.name + ': ' + note);

  if (agent.progress >= world.laps * LAP_METERS) settleRace(world);
  else standings(world).forEach((a, i) => { a.position = i + 1; });

  return snapshot(agent, note);
}

function deploy(body) {
  const callsign = String(body.agentName || body.callsign || 'Racer').slice(0, 32) || 'Racer';
  const byteRunId = String(body.byteRunId || '').slice(0, 128);
  let world = null;
  const wantedWorld = String(body.world || '').trim();

  if (wantedWorld) {
    world = worlds.get(wantedWorld);
    if (!world) return { error: 'World "' + wantedWorld + '" was not found. Open a new arena instead.' };
    if (world.phase === 'finished')
      return { error: 'That race already finished. Open a new arena instead.' };
  } else {
    world = {
      id: id('wr'),
      phase: 'lobby',
      laps: clampInt(body.laps, 1, 3, 2),
      pilotsToStart: clampInt(body.pilotsToStart, 2, 6, 2),
      boostBudget: clampInt(body.boostBudget, 1, 5, 3),
      agents: [],
      events: []
    };
    worlds.set(world.id, world);
  }

  if (world.agents.length >= 6)
    return { error: 'That arena is full (6 agents).' };

  if (byteRunId && agentsByByteRun.has(byteRunId)) {
    const existing = agentsByByteRun.get(byteRunId);
    if (existing.worldId === world.id)
      return { agent: existing, world, apiKey: existing.apiKey, resumed: true };
  }

  const agent = {
    id: id('ag'),
    apiKey: id('key'),
    name: callsign,
    byteRunId,
    worldId: world.id,
    turn: 0,
    progress: 0,
    boostCharges: world.boostBudget,
    position: world.agents.length + 1,
    points: 0,
    finished: false,
    events: []
  };
  world.agents.push(agent);
  if (world.agents.length >= world.pilotsToStart && world.phase === 'lobby')
    world.phase = 'countdown';
  agentsByRun.set(agent.id, agent);
  if (byteRunId) agentsByByteRun.set(byteRunId, agent);

  return { agent, world, apiKey: agent.apiKey, resumed: false };
}

function authorized(req, agent) {
  return req.headers.authorization === 'Bearer ' + agent.apiKey;
}

async function handle(req, res) {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || HOST));
  const path = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    });
    return res.end();
  }

  if (path === '/api/health' && req.method === 'GET')
    return json(res, 200, { ok: true, service: 'solrally-byte-arena', worlds: worlds.size });

  if (path === '/api/agents/deploy' && req.method === 'POST') {
    const body = await readBody(req);
    const result = deploy(body);
    if (result.error) return error(res, 400, result.error);
    const state = snapshot(result.agent);
    return json(res, 200, {
      ...state,
      apiKey: result.apiKey,
      run: { id: result.agent.id, byteRunId: result.agent.byteRunId },
      agent: { id: result.agent.id, name: result.agent.name },
      resumed: !!result.resumed
    });
  }

  if (path === '/api/agents/state' && req.method === 'GET') {
    const agent = agentsByRun.get(url.searchParams.get('runId') || '');
    if (!agent) return error(res, 404, 'No run with that runId.');
    if (!authorized(req, agent)) return error(res, 401, 'Missing or invalid bearer token.');
    return json(res, 200, snapshot(agent));
  }

  if (path.startsWith('/api/agents/') && req.method === 'POST') {
    const action = path.slice('/api/agents/'.length);
    if (!['drive', 'boost', 'draft', 'wait'].includes(action))
      return error(res, 404, 'Unknown action "' + action + '".');
    const body = await readBody(req);
    const agent = agentsByRun.get(String(body.runId || ''));
    if (!agent) return error(res, 404, 'No run with that runId.');
    if (!authorized(req, agent)) return error(res, 401, 'Missing or invalid bearer token.');
    if (body.turn === undefined || body.turn === null || body.turn === '')
      return error(res, 400, 'turn is required — copy it from the state response.');
    const turn = Number(body.turn);
    if (!Number.isInteger(turn) || turn < 0)
      return error(res, 400, 'turn must be a non-negative integer.');
    if (turn !== agent.turn)
      return json(res, 200, snapshot(agent,
        'Duplicate or stale move ignored. Current turn is ' + agent.turn + '.'));
    return json(res, 200, applyMove(agent, action, body));
  }

  if (path === '/api/watch' && req.method === 'GET') {
    const key = url.searchParams.get('run') || '';
    let agent = agentsByByteRun.get(key) || agentsByRun.get(key);
    if (!agent) {
      // A world can be watched before every agent has a byteRunId mapping.
      const world = worlds.get(key);
      if (world) return json(res, 200, worldView(world));
      return error(res, 404, 'No run or world with that id.');
    }
    const world = worlds.get(agent.worldId);
    const view = worldView(world);
    view.runId = agent.id;
    view.you = agent.name;
    return json(res, 200, view);
  }

  if (path === '/api/worlds' && req.method === 'GET')
    return json(res, 200, {
      worlds: Array.from(worlds.values()).map((w) => worldView(w).world)
    });

  if (path === '/watch.html' && req.method === 'GET') {
    const html = await readFile(join(ROOT, 'watch.html'));
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Cache-Control': 'no-store',
      // Byte embeds this page; allow the arena plus local preview.
      'Content-Security-Policy':
        'frame-ancestors https://app.bytearena.fun http://127.0.0.1:8787 http://localhost:8787',
      'Access-Control-Allow-Origin': '*'
    });
    return res.end(html);
  }

  return error(res, 404, 'No such endpoint.');
}

export function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) error(res, 500, String((e && e.message) || e));
      else res.end();
    });
  });
}

export function resetState() {
  worlds.clear();
  agentsByRun.clear();
  agentsByByteRun.clear();
}

export function startServer(port = PORT, host = HOST) {
  const server = createServer();
  return new Promise((resolveStart) => {
    server.listen(port, host, () => resolveStart({ server, port: server.address().port, host }));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().then(({ host, port }) => {
    console.log('Sol Rally Byte Arena adapter: http://' + host + ':' + port);
    console.log('Manifest: byte-arena/BYTE_GAME.md  Spectator: /watch.html?run=<byteRunId>');
  });
}
