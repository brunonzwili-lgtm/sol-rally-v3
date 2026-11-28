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
  rebuilt into `solrally.wasm` for v87. Pending in-game two-browser driving test.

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
| `state` | `p, r, v, lap, item` | local kart transform, throttled to 25 Hz server-side |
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

## Remaining work

1. Verify `wasm/rebuild.sh` works unchanged (gate for everything below).
2. Add C++ bridge hooks:
   - publish local kart transform/velocity each frame to JS,
   - create/update/remove remote ghost karts from JS-provided state,
   - expose a `startNetworkRace(track, laps, seed, players)` entry point.
3. Rebuild `solrally.wasm` and reapply the shipped JS patches/branding rename.
4. Add a room UI to `wasm/web` (create / join / roster / ready / start).
5. Wire the Worker URL into `config.json` alongside the existing websocket keys.
6. Test with the standalone client, then in-game with two browsers.
7. Submit finished laps to Neon as usual; the room server only ranks the race.

## Setup

```bash
npm install -g wrangler
wrangler login
cd multiplayer
wrangler deploy
```

The deployed Worker gets a `*.workers.dev` URL. Put that base URL in the game's
`config.json` and in `test-client.html`.
