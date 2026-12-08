// Small readiness probe used by the client before it decides whether a lap
// should go to the database or straight to the local outbox.
'use strict';

const { sql, hasDb } = require('../lib/neon');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!hasDb) {
    res.status(200).json({ ok: false, db: false });
    return;
  }
  try {
    await sql('SELECT 1 AS ok');
    res.status(200).json({ ok: true, db: true });
  } catch (e) {
    res.status(200).json({ ok: false, db: true, error: String(e && e.message || e).slice(0, 120) });
  }
};
