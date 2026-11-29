// Local end-to-end checks for the Sol Rally Byte Arena adapter.
//   node byte-arena/test.mjs
// No network, no browser, no deploy — everything runs on an ephemeral port.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resetState, startServer } from './server.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
let checks = 0;

function ok(condition, label) {
  assert.ok(condition, label);
  checks += 1;
  console.log('  ok  ' + label);
}

async function main() {
  resetState();
  const { server, port, host } = await startServer(0, '127.0.0.1');
  const base = 'http://' + host + ':' + port;

  try {
    async function call(path, { method = 'GET', body, token } = {}) {
      const headers = {};
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (token) headers.authorization = 'Bearer ' + token;
      const res = await fetch(base + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      let payload = null;
      try { payload = await res.json(); } catch (_) {}
      return { res, payload };
    }

    console.log('Sol Rally Byte Arena — local test');
    const health = await call('/api/health');
    ok(health.res.status === 200 && health.payload.ok === true, 'health endpoint is up');

    const a = await call('/api/agents/deploy', {
      method: 'POST',
      body: {
        agentName: 'ByteAce', world: '', byteRunId: 'byte_run_A',
        laps: 1, pilotsToStart: 2, boostBudget: 3
      }
    });
    ok(a.res.status === 200 && !!a.payload.apiKey, 'first agent deployed with apiKey');
    ok(a.payload.world.phase === 'lobby', 'new arena is waiting in lobby');
    const runA = a.payload.run.id;
    const worldId = a.payload.world.id;
    const tokenA = a.payload.apiKey;

    const s1 = await call('/api/agents/state?runId=' + runA, { token: tokenA });
    const s2 = await call('/api/agents/state?runId=' + runA, { token: tokenA });
    ok(s1.res.status === 200 && JSON.stringify(s1.payload) === JSON.stringify(s2.payload),
      'state reads are side-effect-free and stable');

    const unauth = await call('/api/agents/state?runId=' + runA);
    ok(unauth.res.status === 401 && /bearer token/i.test(unauth.payload.error),
      'state endpoint rejects a missing bearer token in words');

    const b = await call('/api/agents/deploy', {
      method: 'POST',
      body: {
        agentName: 'RivalRex', world: worldId, byteRunId: 'byte_run_B',
        laps: 3, pilotsToStart: 6, boostBudget: 5
      }
    });
    ok(b.res.status === 200 && b.payload.world.phase === 'countdown',
      'second agent joined the same world; grid is countdown');
    ok(b.payload.roster.length === 2 && b.payload.roster.some((r) => r.isYou),
      'roster lists both pilots and marks self');
    ok(b.payload.world.laps === 1 && b.payload.world.boostBudget === 3,
      'joining agent inherits the world rules set by the creator');
    const runB = b.payload.run.id;
    const tokenB = b.payload.apiKey;

    const driveA = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 0, line: 'inside' }
    });
    ok(driveA.res.status === 200 && driveA.payload.turn === 1 && driveA.payload.progress === 7,
      'drive action advances exactly one turn by the line rule (wrong line on a straight)');
    ok(driveA.payload.world.phase === 'racing', 'first move starts the race');

    const retry = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 0, line: 'inside' }
    });
    ok(retry.payload.progress === driveA.payload.progress &&
       /Duplicate or stale/i.test(retry.payload.notice),
      'repeated move is idempotent and explains itself');

    const futureTurn = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 99, line: 'inside' }
    });
    ok(futureTurn.res.status === 200 && /Duplicate or stale/i.test(futureTurn.payload.notice) &&
       futureTurn.payload.progress === driveA.payload.progress,
      'a turn from the future is ignored in words without changing the race');

    const badLine = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 1, line: 'diagonal' }
    });
    ok(/Unknown line/i.test(badLine.payload.notice) && badLine.payload.turn === 1,
      'invalid line is legibly rejected without consuming the turn');

    const driveB = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenB,
      body: { runId: runB, turn: 0, line: 'middle' }
    });
    const driveB2 = await call('/api/agents/drive', {
      method: 'POST',
      token: tokenB,
      body: { runId: runB, turn: 1, line: 'middle' }
    });
    ok(driveB2.payload.progress === 23, 'rival accumulates progress independently');

    const draft = await call('/api/agents/draft', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 1, target: b.payload.agentId }
    });
    ok(/Slipstream/i.test(draft.payload.notice) && draft.payload.progress === 19,
      'drafting a rival 1-30 m ahead gains 12 m');

    const boost = await call('/api/agents/boost', {
      method: 'POST',
      token: tokenA,
      body: { runId: runA, turn: 2, line: 'inside' }
    });
    ok(boost.payload.boostCharges === 2 && boost.payload.progress > draft.payload.progress,
      'boost spends a charge and adds distance');

    let finalA = boost.payload;
    let guard = 0;
    while (finalA.status !== 'finished' && guard++ < 40) {
      const line = finalA.nextCorner === 'left' ? 'inside'
        : finalA.nextCorner === 'right' ? 'outside' : 'middle';
      const useBoost = finalA.boostCharges > 0 && guard % 3 === 0;
      const step = await call('/api/agents/' + (useBoost ? 'boost' : 'drive'), {
        method: 'POST',
        token: tokenA,
        body: { runId: runA, turn: finalA.turn, line }
      });
      ok(step.res.status === 200, 'race step ' + guard + ' accepted');
      finalA = step.payload;
    }
    ok(finalA.status === 'finished', 'race reaches a finished state');
    ok([1, 2].includes(finalA.position) && Number.isFinite(finalA.points),
      'final answer carries position and a numeric score for result.win/score');
    ok(finalA.roster.length === 2 && finalA.roster.every((r) => r.finished),
      'final roster marks every pilot finished');

    const finalB = await call('/api/agents/state?runId=' + runB, { token: tokenB });
    ok(finalB.payload.status === 'finished' &&
       finalB.payload.position !== finalA.position &&
       Number.isFinite(finalB.payload.points),
      'the rival sees the same finished world with the other position');

    const sticky = await call('/api/agents/state?runId=' + runA, { token: tokenA });
    ok(sticky.payload.status === 'finished' && sticky.payload.progress === finalA.progress,
      'finished state is sticky, not a 404');

    const watch = await call('/api/watch?run=byte_run_A');
    ok(watch.res.status === 200 && watch.payload.status === 'finished' &&
       watch.payload.roster.length === 2,
      'spectator endpoint serves this run without credentials');

    const watchPage = await fetch(base + '/watch.html?run=byte_run_A');
    const csp = watchPage.headers.get('content-security-policy') || '';
    ok(watchPage.status === 200 &&
       /text\/html/.test(watchPage.headers.get('content-type') || '') &&
       /frame-ancestors https:\/\/app\.bytearena\.fun/.test(csp) &&
       !watchPage.headers.get('x-frame-options'),
      'watch page is text/html and allows the Byte arena to embed it');

    const manifest = await readFile(join(ROOT, 'BYTE_GAME.md'), 'utf8');
    const block = manifest.match(/```json\s*([\s\S]*?)```/);
    ok(!!block, 'BYTE_GAME.md contains a JSON block');
    const doc = JSON.parse(block[1]);
    const api = doc.api || {};
    ok(api.baseUrl === 'http://127.0.0.1:8787' &&
       api.watchUrl.includes('{{runId}}') &&
       api.finish.path === 'status' &&
       api.result.win.path === 'position' &&
       api.result.score.path === 'points',
      'manifest declares local baseUrl, watchUrl, finish and result');
    ok(api.multi.shared === true && api.multi.mode === 'arena' &&
       api.multi.worldId === 'world.id' &&
       api.multi.lobby.waiting.path === 'world.phase' &&
       api.actions.length === 4,
      'manifest declares a shared arena with lobby waiting and four actions');

    console.log('\n' + checks + ' checks passed.');
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

main().catch((e) => {
  console.error('\nFAILED:', e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
