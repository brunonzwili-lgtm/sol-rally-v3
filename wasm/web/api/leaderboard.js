// Leaderboard read/write endpoint.
//
// GET  /api/leaderboard?track_id=...&mode=...&limit=200
// POST /api/leaderboard  { track, trackId, kart, mode, lapTimeMs, player }
//
// Rows are keyed by (track_id, mode), so the same track keeps a separate board
// per game mode. Each board shows one row per player: their best lap.
'use strict';

const { sql, jsonBody, clampStr, clampInt, hasDb } = require('../lib/neon');
const { kartName } = require('../lib/karts');

const GUESTS = new Set(['guest', 'anonymous', 'anon', '']);

// Stored mode slugs come from RaceManager::getMinorModeName(). Older clients
// send "Race", so aliases are folded onto the slugs the game now emits.
const MODE_ALIASES = {
  normal: 'normal',
  race: 'normal',
  'time-trial': 'time-trial',
  timetrial: 'time-trial',
  'lap-trial': 'lap-trial',
  laptrial: 'lap-trial',
  'follow-the-leader': 'follow-the-leader',
  battle: 'battle',
  '3-strikes': 'battle',
  ffa: 'ffa',
  'free-for-all': 'ffa',
  ctf: 'ctf',
  'capture-the-flag': 'ctf',
  soccer: 'soccer',
  'egg-hunt': 'egg-hunt',
  easter: 'egg-hunt'
};

function normMode(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw) return 'normal';
  return MODE_ALIASES[raw] || raw.slice(0, 32);
}

function isGuest(name) {
  return GUESTS.has(String(name || '').trim().toLowerCase());
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!hasDb) {
    res.status(503).json({ error: 'db_unavailable' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const trackId = clampStr(req.query && req.query.track_id, 128, '');
      const modeRaw = clampStr(req.query && req.query.mode, 32, '');
      // No mode parameter means "every mode" (all-records screen and older
      // clients); an explicit mode narrows the board to that game mode.
      const mode = modeRaw ? normMode(modeRaw) : '';
      const limit = clampInt(req.query && req.query.limit, 1, 200, 200);

      const where = [
        'player IS NOT NULL',
        'lap_time_ms > 0',
        "lower(trim(player)) NOT IN ('guest', 'anonymous', 'anon', '')"
      ];
      const params = [];

      if (trackId) {
        params.push(trackId);
        where.push('track_id = $' + params.length);
      }
      if (mode) {
        params.push(mode);
        where.push('mode = $' + params.length);
      }
      params.push(limit);

      // DISTINCT ON keeps the fastest row per player on each track+mode
      // (the ORDER BY starts with the same expressions), so repeat racers
      // occupy one slot with their best lap instead of flooding a board with
      // every attempt, and one track's record never hides another track's.
      const rows = await sql(
        `SELECT track, player, kart, mode, lap_time_ms
           FROM (
             SELECT DISTINCT ON (track_id, mode, lower(trim(player)))
                    track, player, kart, mode, lap_time_ms
               FROM race_results
              WHERE ${where.join(' AND ')}
              ORDER BY track_id, mode, lower(trim(player)), lap_time_ms ASC
           ) best
          ORDER BY lap_time_ms ASC
          LIMIT $${params.length}`,
        params
      );

      // Short shared cache: the leaderboard does not need to be second-fresh,
      // and this keeps a crowd from turning into a crowd of identical queries.
      res.setHeader('Cache-Control', 'public, max-age=10, s-maxage=20');
      res.status(200).json({ rows });
      return;
    }

    if (req.method === 'POST') {
      const b = jsonBody(req);
      const player = clampStr(b.player, 64, 'Guest');
      if (isGuest(player)) {
        res.status(400).json({ error: 'guest' });
        return;
      }

      const track = clampStr(b.track, 128, 'Track');
      const trackId = clampStr(b.trackId, 128, '');
      const kart = kartName(clampStr(b.kart, 64, 'Kart'));
      const mode = normMode(b.mode);
      const lapTimeMs = clampInt(b.lapTimeMs, 0, 24 * 60 * 60 * 1000, 0);

      await sql(
        `INSERT INTO race_results (track, track_id, player, kart, mode, lap_time_ms)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [track, trackId, player, kart, mode, lapTimeMs]
      );

      res.status(200).json({ ok: true });
      return;
    }

    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    console.error('leaderboard error', e);
    res.status(500).json({ error: 'db_error' });
  }
};
