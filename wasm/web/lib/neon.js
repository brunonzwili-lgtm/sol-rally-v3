// Shared Neon Postgres helper for the Arc Rally API routes.
//
// The browser used to connect to Neon directly with an owner-level connection
// string embedded in neon-config.js. That string is no longer shipped: every
// query now goes through these same-origin Vercel functions, and the
// credential lives only in the NEON_CONN environment variable.
//
// Neon exposes a small HTTP SQL endpoint on the compute host. Using it keeps
// the functions dependency-free (no npm install, no connection pool to warm).
'use strict';

const CONN = String(process.env.NEON_CONN || '');

const HOST = (function () {
  if (!CONN) return '';
  try {
    // The pooled host also serves /sql, but the direct compute host is the
    // canonical endpoint. Strip the "-pooler" suffix if present.
    return new URL(CONN).hostname.replace(/-pooler/, '');
  } catch (e) {
    return '';
  }
})();

async function sql(query, params) {
  if (!CONN || !HOST) throw new Error('NEON_CONN is not configured');

  const res = await fetch('https://' + HOST + '/sql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Neon-Connection-String': CONN,
    },
    body: JSON.stringify({ query: String(query), params: params || [] }),
  });

  const text = await res.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = { message: text.slice(0, 300) };
    }
  }

  if (!res.ok || data.error || data.message) {
    const err = new Error(String((data && (data.message || data.error)) || ('Neon HTTP ' + res.status)));
    err.status = res.status;
    throw err;
  }

  return Array.isArray(data.rows) ? data.rows : [];
}

function jsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) {
    try {
      return JSON.parse(req.body);
    } catch (e) {
      return {};
    }
  }
  return {};
}

function clampStr(value, max, fallback) {
  const s = String(value == null ? '' : value).trim();
  return (s || fallback || '').slice(0, max);
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

module.exports = {
  sql,
  jsonBody,
  clampStr,
  clampInt,
  hasDb: !!(CONN && HOST),
};
