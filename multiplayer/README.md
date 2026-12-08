# Sol Rally multiplayer

Room-code multiplayer for Sol Rally. This is the real-time path: players create a
room, share a short code, the host sets the player limit, and everyone starts the
same race together and sees each other driving.

## Status

- Worker + Durable Object: **deployed and verified** at
  `https://solrally-multiplayer.jahnetkiminza.workers.dev`.
- Room flow (create/join/roster/ready/auto-start/state/lap/results/quality
  mismatch rejection): **passing** via `/tmp/mp_ws_test2.mjs`.
- In-game room UI (MULTIPLAYER button): **verified in two browsers** — create,
  join, roster, host start, and `__stkMpStart` handoff all work.
- C++ bridge (`src/utils/multiplayer_bridge.*`, network-mode `GhostKart`):
  shipped in the live build; both clients see and drive around each other.
- Free-tier shaping: **verified against the deployed Worker** — a client sending
  at 50 Hz is relayed at 10/s per player (80 ms server clamp), and the browser
  interpolates the 10 Hz stream so remote karts still move smoothly.

## Architecture

```
Browser (Vercel static site)
   |  POST /api/rooms  -> create room, get code + host token
   |  GET  /api/rooms/:code -> inspect room before joining
   |  WS   /ws?code=...&name=...&quality=...&token=...
   v
Cloudflare Worker (worker.js)
   |  routes by room code to one Durable Object instance per room
   v
RoomDurableObject
   - roster, capacity, host privileges, ready state
   - pins track / quality tier / laps / seed for the room
   - relays kart state, lap events and results
```

Cloudflare Durable Objects are a good fit: a room is naturally a single isolated
stateful object, WebSockets are handled natively, and there is no separate Redis
or database to operate.

## Free-tier shaping

Incoming WebSocket messages are billed at a 20:1 ratio against the Workers Free
allowance (100,000 requests/day); outgoing relay messages are free. The service
therefore shapes the *sender* side:

- The game client publishes state at 10 Hz instead of the render rate, skips
  identical idle frames, and interpolates remote karts client-side so the lower
  packet rate still looks smooth.
- The room server clamps state to one message per 80 ms per player, so a cached
  or modified client sending at 30 Hz is still limited.
- Lobby messages (ready/kart/start/...) are capped at 40 per 5 s per player and
  a single frame above 4 KB is dropped.
- Room creation is admitted by the registry: at most 40 live rooms and 8 new
  rooms per IP per hour. Rooms already close after 10 minutes with no players.

At 10 Hz a full four-player room costs roughly 2 requests/second, so the daily
free request allowance covers about 13 room-hours of continuous racing.

## Files

- `worker.js` — Worker + `RoomDurableObject` (room create/join/relay).
- `wrangler.toml` — Worker config and DO migration.
- `test-client.html` — standalone UI to exercise the room flow without the game.

## Wire protocol

Client to server (JSON):

| type | payload | meaning |
|---|---|---|
| `ready` | `value: bool` | ready toggle; auto-start when full and all ready |
| `kart` | `kart: string` | set/change own kart (waiting/full only) |
| `track` | `track, laps` | host-only track change before the race |
| `start` | — | host-only; validates 2+ ready players and starts countdown |
| `state` | `p, r, v, lap, item` | local kart transform; client sends at 10 Hz, server clamps to 80 ms |
| `lap` | `lap, time` | lap completed |
| `finish` | `time` | race finished (sent once by the race bridge) |
| `rematch` | — | host-only; returns a finished room to the lobby |
| `close` | — | host-only; closes the room and removes it from the registry |
| `leave` | — | leave room |

Server to client:

| type | payload | meaning |
|---|---|---|
| `welcome` | `you, session, room, players` | assigned id, reconnect token, room config |
| `roster` | `players` | roster changed (includes kart + connected) |
| `room` | `room` | host changed track/laps |
| `countdown` | `seconds, endsAt, track, laps` | server-authoritative countdown |
| `phase` | `phase` | lifecycle state changed |
| `start` | `track, quality, laps, seed, phase, players` | begin the race (legacy handoff) |
| `state` | `from, p, r, v, lap, item` | another kart's state |
| `lap` | `from, lap, time` | lap completed |
| `results` | `results, phase` | sorted results |
| `rematch` | `players, phase` | back to lobby with ready states reset |
| `close` | `reason` | room closed |
| `error` | `message` | rejected action |

## Sol Rally-specific constraint

The shipped quality packs contain different track sets (low has Snow Peak and
Ravenbridge Mansion; mid/high have a different set including Hacienda and
Scotland). A room therefore pins a `quality` tier and `track` at creation, and
the WebSocket join rejects players on a different tier. Without this rule a
player could join a room whose track their browser never downloaded.

## Free-tier limits to watch

1. Requests: 100k/day. A 4-player room at 10 Hz is ~2 req/s, so plan for roughly
   13 room-hours/day across all rooms.
2. Duration: 13k GB-s/day at 128 MB. A connected room bills while accepted, so
   idle rooms are closed after 10 minutes and the client does not keep a socket
   open outside the room screen.
3. WebSocket hibernation is the next big lever if traffic outgrows the free
   tier; it needs the room state to move from the in-memory `sessions` map to
   `state.acceptWebSocket()` + storage.

## Setup

```bash
npm install -g wrangler
wrangler login
cd multiplayer
wrangler deploy
```

The deployed Worker gets a `*.workers.dev` URL. Put that base URL in the game's
`config.json` and in `test-client.html`.
