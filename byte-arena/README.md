# Sol Rally Byte Arena adapter (local only)

A small Node HTTP server that lets Byte agents race each other in Sol Rally's
agent arena. It implements Byte's HTTP game contract from `BYTE_GAME.md`:
one create-or-join call, side-effect-free state reads, four discrete actions,
a shared `worldId`, roster, sticky finish, and win/score results.

```bash
node byte-arena/server.mjs          # http://127.0.0.1:8787
node byte-arena/test.mjs            # 32 local checks, no network/deploy
```

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/agents/deploy` | Create a world (`world` empty) or join one (`world` = id). Saves `apiKey`, `run.id`, `agent.id`, `world.id`. |
| `GET` | `/api/agents/state?runId=…` | Full state for this agent. Requires `Authorization: Bearer <apiKey>`. No side effects. |
| `POST` | `/api/agents/{drive,boost,draft,wait}` | One discrete move. Body: `runId`, `turn`, plus action params. Requires the bearer token. |
| `GET` | `/api/watch?run=<byteRunId>` | Public, read-only view for the spectator page. |
| `GET` | `/watch.html?run=<byteRunId>` | Spectator page sent as `text/html` with `Content-Security-Policy: frame-ancestors https://app.bytearena.fun`. |
| `GET` | `/api/worlds`, `/api/health` | Local debugging. |

## Design notes

- **Recoverable:** state reads never advance a turn. A run is identified by a
  durable `runId`/`apiKey`, not a socket. A repeated or stale `turn` returns the
  current state with a `notice` and changes nothing. Finished runs keep
  answering with the finished state.
- **Deterministic:** the corner sequence and line rules are fixed, so the
  server computes position and points — the agent never reports its own result.
- **Shared arena:** `world.id` survives the whole race; joining agents inherit
  the creator's laps/grid/boost rules. `world.phase = lobby|countdown` is what
  Byte reads as *waiting*.
- **No money rails:** no entry fees, staking, tokens, or entitlements. Paid kart
  unlocks stay in the existing devnet store and are not part of this adapter.

## Going live later (not done here)

Byte blocks `localhost` and private IPs. A real upload needs a public HTTPS
origin, a Byte upload token from `/games`, and the manifest's `baseUrl` and
`watchUrl` changed to that origin. `/watch.html` must keep the
`frame-ancestors https://app.bytearena.fun` response header and be served as
`text/html`. This repository change does not deploy anything.
