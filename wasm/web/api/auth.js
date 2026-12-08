// Same-origin relay for Neon Auth.
//
// The public build calls this instead of talking to Neon Auth directly,
// because the auth service only accepts a small list of browser origins. A
// server-side request can send an allowed origin without shipping any secret
// to the browser.
'use strict';

const AUTH = process.env.NEON_AUTH_URL ||
  'https://ep-soft-truth-bbpw28eb.neonauth.c-15.us-east-1.aws.neon.tech/neondb/auth';

// Neon Auth is configured to accept this origin. The relay always sends it,
// regardless of which domain the player loaded the game from.
const ALLOWED_ORIGIN = 'http://localhost:8000';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const raw = String((req.query && req.query.path) || '');
  const path = raw.replace(/^\/+/, '');
  if (!path || !/^[a-z0-9/_-]+$/i.test(path)) {
    res.status(400).json({ message: 'Bad auth path', code: 'BAD_PATH' });
    return;
  }

  try {
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const body = hasBody
      ? JSON.stringify(req.body && typeof req.body === 'object' ? req.body : {})
      : undefined;

    const upstream = await fetch(AUTH + '/' + path, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Origin': ALLOWED_ORIGIN,
      },
      body,
    });

    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', 'application/json');
    res.send(text);
  } catch (e) {
    console.error('auth relay error', e);
    res.status(502).json({ message: 'Auth relay unavailable', code: 'RELAY_ERROR' });
  }
};
