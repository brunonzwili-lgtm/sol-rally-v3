// Player identity endpoint.
//
// GET  /api/users?id=privy:...      -> { found, nickname }
// GET  /api/users?list=1            -> { users: [{ nickname, provider, created_at }] }
// POST /api/users { id, nickname, email, provider } -> { ok, nickname }
//
// Nickname collision handling lives here so two browsers cannot race the same
// name into the table: the server checks and appends the stable Privy suffix.
'use strict';

const { sql, jsonBody, clampStr, hasDb } = require('../lib/neon');

function baseNick(value) {
  return clampStr(value, 24, 'Racer') || 'Racer';
}

function suffixFor(id) {
  return String(id || '').replace(/[^a-z0-9]/gi, '').slice(-4).toLowerCase() || '0001';
}

async function uniqueNickname(desired, pid) {
  const base = baseNick(desired);
  const suffix = suffixFor(pid);
  let nick = base;

  for (let attempt = 0; attempt < 12; attempt++) {
    const rows = await sql(
      `SELECT privy_id FROM solrally_users
        WHERE lower(nickname) = lower($1) AND privy_id <> $2
        LIMIT 1`,
      [nick, pid]
    );
    if (!rows.length) return nick;

    const stemLength = Math.max(1, 24 - (suffix.length + 1 + String(attempt).length));
    nick = (base.slice(0, stemLength) + '-' + suffix + (attempt ? String(attempt) : '')).slice(0, 24);
  }

  return base;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!hasDb) {
    res.status(503).json({ error: 'db_unavailable' });
    return;
  }

  try {
    if (req.method === 'POST') {
      const b = jsonBody(req);
      const id = clampStr(b.id, 128, '');
      if (!id) {
        res.status(400).json({ error: 'missing_id' });
        return;
      }

      const desired = baseNick(b.nickname);
      const finalNick = await uniqueNickname(desired, id);
      const email = clampStr(b.email, 254, '');
      const provider = clampStr(b.provider, 32, 'Privy');

      await sql(
        `INSERT INTO solrally_users (privy_id, nickname, email, provider, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (privy_id) DO UPDATE SET
           nickname = EXCLUDED.nickname,
           email = EXCLUDED.email,
           provider = EXCLUDED.provider,
           updated_at = now()`,
        [id, finalNick, email, provider]
      );

      res.status(200).json({ ok: true, nickname: finalNick });
      return;
    }

    if (req.method === 'GET') {
      const id = clampStr(req.query && req.query.id, 128, '');

      if (id) {
        const rows = await sql(
          'SELECT nickname FROM solrally_users WHERE privy_id = $1 LIMIT 1',
          [id]
        );
        if (rows.length && rows[0].nickname) {
          res.status(200).json({ found: true, nickname: String(rows[0].nickname) });
        } else {
          res.status(200).json({ found: false });
        }
        return;
      }

      if (req.query && (req.query.list === '1' || req.query.list === 'true')) {
        const rows = await sql(
          `SELECT nickname, provider, created_at
             FROM solrally_users
            ORDER BY created_at DESC
            LIMIT 50`
        );
        res.status(200).json({ users: rows });
        return;
      }

      res.status(400).json({ error: 'missing_id' });
      return;
    }

    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'method_not_allowed' });
  } catch (e) {
    console.error('users error', e);
    res.status(500).json({ error: 'db_error' });
  }
};
