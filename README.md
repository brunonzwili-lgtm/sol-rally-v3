# Sol Rally

> 🏁 Sol Rally

A 3D multiplayer kart-racing universe built with WebAssembly and Solana, bringing competitive arcade racing, on-chain digital ownership and agent-compatible gameplay together.

Sol Rally is a browser-based 3D kart-racing game that brings the excitement of traditional arcade racing into the Solana ecosystem. Built in C++ with the Irrlicht engine and cross-compiled to WebAssembly, it delivers an immersive racing experience directly in the browser, without requiring players to download a traditional desktop game.

### The Vision

Blockchain gaming doesn't have to feel like interacting with a financial application disguised as a game. Players should be able to discover a game, jump into a race, challenge friends and enjoy the experience without needing to understand blockchain first.

Sol Rally takes a gameplay-first approach: build a racing experience worth playing on its own, then make blockchain functionality a meaningful extension of that experience.

### Our Goal

Build a recognizable 3D racing universe where traditional gaming, blockchain infrastructure and AI-agent interactions converge, with Solana powering the underlying digital gaming economy.

This README describes what is actually in the repository today.

---

## Table of Contents

- [Overview](#overview)
- [Tech Stack](#tech-stack)
- [Features](#features)
- [Current Status](#current-status)
- [Architecture](#architecture)
- [Getting Started](#getting-started)
- [Configuration](#configuration)
- [Running Locally](#running-locally)
- [Building from Source](#building-from-source)
- [Working with Game Assets](#working-with-game-assets)
- [Asset Loading and Rendering](#asset-loading-and-rendering)
- [Multiplayer](#multiplayer)
- [Solana Store, Identity, and Agents](#solana-store-identity-and-agents)
- [Leaderboard and Accounts](#leaderboard-and-accounts)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [Roadmap](#roadmap)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)
- [License](#license)

---

## Overview

There are three main tracked areas in this repository, plus the Worker source and the local agent adapter:

1. `src/` - the C++ game engine (physics, AI, items, tracks, karts, in-game GUI).
2. `data/` - built-in configuration, GUI layouts, icons, skins, shaders and translations.
3. `wasm/` - the Emscripten build scripts and the static web site in `wasm/web/`.
4. `multiplayer/` - the tracked Cloudflare Worker room service and its protocol notes.
5. `byte-arena/` - the local Byte agent adapter and its game manifest.

A raw asset pack (karts, tracks, music, textures) and build outputs are **not** in this repository. The Worker source is tracked here and is deployed separately; the game reaches it by URL. A fresh clone therefore has no compiled WASM engine and no packed asset archives - those are gitignored build outputs you must build or copy in.

```
  +---------------------- THIS REPOSITORY (tracked) -----------------------+
  |                                                                        |
  |  src/          C++ engine + in-game screens                             |
  |  data/         built-in config, GUI, skins, shaders, translations       |
  |  wasm/         build scripts + the static site in wasm/web/             |
  |  multiplayer/  Cloudflare Worker room service source                   |
  |  byte-arena/   local Byte agent adapter + BYTE_GAME.md                  |
  |  android/      two tracked Seeker WebView bridge classes                |
  |  .github/      issue and pull-request templates                         |
  |  root docs     README, INSTALL, NETWORKING, CHANGELOG, CMakeLists.txt   |
  +------------------------------------------------------------------------+
                                    |
                                    | consumes (by URL / local path)
                                    v
  +-------------------- EXTERNAL / LOCAL-ONLY (not tracked) ----------------+
  |  asset pack       raw karts, tracks, music, textures you supply         |
  |  build output     cmake_build/, wasm/web/game/, wasm/prefix/, ~/emsdk    |
  |  credentials      config.json, neon-config.js, Privy secret (server)    |
  +------------------------------------------------------------------------+
```

### What runs today

| Component | State |
| --- | --- |
| C++ engine compiled to `wasm32` | Working |
| WebGL rendering, audio, input, saved settings | Working |
| Low / mid / high asset tiers, 20 MB chunked download with progress | Working; archives repacked at `data_version` 153 |
| IndexedDB cache for assets and saves | Working |
| Sol Rally landing page, top navigation, vertical pills, themed panels and item icons | Working; track/GP screens and thumbnails were rebranded in the same pass |
| Mobile-friendly landing page and touch driving controls | Working |
| Seven branded karts and the in-game Kart Market | Working; cosmetic unlocks only, all kart stats are equal |
| Solana devnet kart store | Working on devnet; the Worker checks entitlement PDAs before a race |
| Privy sign-in and Solana Seeker Connect | Working locally; the public build relays Privy auth same-origin |
| In-game multiplayer room screen and remote karts | Working end to end in two browsers |
| Cloudflare Worker room service | Deployed and working; source kept in `multiplayer/` |
| Online leaderboard backed by Neon Postgres | Working |
| Guest lap recording | Working; guest laps are stored but hidden from the public board |
| Byte Arena agent adapter | Local only; not uploaded to Byte or deployed |
| Custom kart/character **geometry** | Not implemented; shipped karts are texture reskins on existing models |

---

## Tech Stack

| Layer | Technology | What it does here | Where it lives |
| --- | --- | --- | --- |
| Engine | C++ / Irrlicht-derived engine | Physics, AI, items, laps, tracks, karts, in-game GUI | `src/`, `data/` |
| Web runtime | Emscripten + WebAssembly (`solrally.wasm`) | Compiles the engine to a browser binary; no native install | `wasm/build.sh`, `wasm/web/game/` |
| Rendering | WebGL + GLSL shaders | Draws 3D tracks and karts, lighting, particles, night and bloom effects | `src/graphics/`, `data/shaders/` |
| Site and loader | Vanilla JS modules, HTML, CSS | Landing page, tier picker, cache loader, launch, room and store overlays | `wasm/web/` |
| Asset delivery | Numbered `.tar.gz` chunks + manifest, IndexedDB cache | Background download, gunzip into Emscripten virtual FS, fast repeat loads | `wasm/pack_assets.sh`, `wasm/web/script.js` |
| Realtime rooms | Cloudflare Workers + Durable Objects | HTTP create/join, WebSocket roster, state, ready and results relay | `multiplayer/` |
| Persistence | Neon Postgres over serverless HTTP | Leaderboard, lap records, account state; localStorage fallback | `wasm/web/db.js` |
| Identity | Privy + same-origin Vercel function | Public sign-up/sign-in without shipping the app secret | `wasm/web/privy-auth.js`, `wasm/vercel/api/auth.js` |
| On-chain ownership | Solana devnet program + PDAs | Cosmetic kart entitlements checked before a race | `wasm/web/game/kart_catalog.json`, Worker |
| Wallet hook | Solana Seeker Connect / Wallet Standard | Local-only Seeker address fed into the same entitlement snapshot | `wasm/web/seeker.js` |
| Agent play | Byte Arena HTTP contract | Local agent-vs-agent adapter, spectator page, deterministic scoring | `byte-arena/` |
| Hosting | Vercel static site with COOP/COEP/CORP headers | Serves the game with cross-origin isolation; `/kart-store.html` is exempt | `wasm/vercel.json` |
| Build and test tooling | CMake, bash, Python, Node.js | Build engine, pack tiers, run local server, run adapter checks | `CMakeLists.txt`, `wasm/`, `byte-arena/test.mjs` |

In one line: **C++/Irrlicht → Emscripten/WASM → vanilla JS static site**, with Cloudflare Durable Objects for rooms, Neon for records, Solana devnet PDAs for cosmetic ownership, Privy/Seeker for identity, and a Byte-compatible HTTP adapter for agents.

---

## Features

### Implemented

- **Full kart racing in the browser.** Physics, AI opponents, item boxes, laps, results, replay data and audio.
- **Sol Rally presentation.** Themed landing page with looping background video, top pill navigation, vertical pills, transparent panels, orange outlines, 3-per-row track grid, themed GUI skins, icons and effects. The track select and grand-prix screens and their thumbnails were reworked with the new branding.
- **Seven branded karts.** Sonic, Havoc, Kiki, Rabbi, Nitro, Phantom and Foxy are selectable in game. They are new textures/icons on existing engine models (`emule`, `newkart3` through `newkart7`, and `piratefox`); handling and speed are identical, so unlocks are cosmetic.
- **In-game Kart Market.** Opened from the game, not from a landing-page link. It reads a devnet catalog, shows the seven cards, and uses an embedded checkout iframe with `credentialless` embedding. There is no visible `/kart-store.html` link in the game shell.
- **Active devnet store.** A Solana devnet program owns store/treasury PDAs and per-kart entitlement PDAs. The multiplayer Worker rejects a locked kart before a race starts; the paid karts are Kiki, Rabbi and Phantom.
- **Identity options.** Privy handles public sign-up/sign-in through a same-origin Vercel relay, with local-account fallback. A Solana Seeker button uses Wallet Standard / Seeker Connect and feeds the same entitlement snapshot.
- **Quality tiers.** Low (256 px textures), mid (512 px) and high (1024 px) packs are packed separately; the player picks one on the landing page.
- **Fast repeat loads.** Assets and saves are cached in IndexedDB; a version key in `wasm/web/script.js` invalidates the cache when assets change.
- **Touch controls.** The landing page scrolls on small screens so **Start Game** stays reachable, and driving controls are available on phones.
- **Real-time multiplayer.** Create or join a room by code, see the roster, ready up, and let the host start a race. A room pins its track, quality tier, lap count and seed so everyone loads the same content. This path is now verified in two simultaneous browser tabs, including remote kart state.
- **Online leaderboard.** Race records go to a Neon Postgres table through a small JS bridge. If the database is not configured, results fall back to local storage.
- **Byte Arena adapter.** A local Node HTTP server implements Byte's game contract for agent-vs-agent races, with a spectator page and deterministic, server-scored results.
- **Local development server** that sends the COOP/COEP/CORP headers WebAssembly needs.

### Not implemented

- New kart/driver geometry. Reskins shipped so far replace textures on existing models; the engine only loads `.spm` and `.b3d` models.
- Native desktop/mobile packaging. The supported target is the browser build.
- Live staking, a peer-to-peer shop, and additional chains. These are roadmap items; no money rails are enabled today.
- Native Seeker Kotlin flow and a public Byte upload. The web Wallet Standard path and the local Byte adapter are the shipped versions.

---

## Current Status

- The game has been played end to end in two browser tabs at the same time: room created, second player joined, both readied, host started, both entered the same track, and remote kart state was received.
- A mismatched quality tier is rejected on join with a clear message.
- The leaderboard screen can read and write records when a Neon connection is configured.
- The current cache version is `153` in `wasm/web/script.js`. The high/mid/low archives and the kart catalog (`?v=3`) were repacked for that version.
- The last production deploy was commit `f73e9b8` ("Keep kart unlocks inside the game and ship multiplayer store"). `solrally.vercel.app` still serves `script.js?v=168`, `solrally.js?v=134`, `privy-auth.js?v=18`, `kart-store.js?v=5` and `multiplayer.js?v=113`.
- That live site does **not** serve `seeker.js`. The local `neon` branch serves `script.js?v=169` plus `seeker.js`; its tip is `082876a` ("Add local Byte Arena agent arena and Solana Seeker hook"). No deploy followed that commit.
- The `neon` branch is the release branch. The default branch is not used for this build.

---

## Architecture

### High-level layers

```
  LAYER 1   STATIC SITE                  wasm/web/ on any static host
            +---------------------------------------------------------------+
            | index.html -> script.js -> [config.json | IndexedDB cache]    |
            |                        -> game/solrally.js + solrally.wasm    |
            +---------------------------------------------------------------+
                               |
  LAYER 2   BROWSER RUNTIME             one copy per player; no server owns physics
            +---------------------------------------------------------------+
            | C++ engine (WASM): physics / AI / items / track / race / GUI  |
            |       ^                                     |                 |
            |       | globalThis.solrallyMp               | JS bridges      |
            | multiplayer.js (room client)          db.js (leaderboard)     |
            +------------------+--------------------------+-----------------+
                               | HTTPS                    | HTTPS
  LAYER 3   EXTERNAL SERVICES            deployed separately; room source in multiplayer/
            +------------------v---------+  +-------------------------------+
            | Cloudflare Worker          |  | Neon Postgres                 |
            | RoomDurableObject / room   |  | race_results table            |
            | HTTP create/join + WS relay|  | leaderboard + account state   |
            +----------------------------+  +-------------------------------+
```

The room service relays player transforms and lap events. It does not own the race simulation; each browser runs its own copy of the game and draws remote karts from the states it receives.

The loader downloads the selected data archive in numbered 20 MB chunks with a manifest, inflates it, and writes the files into Emscripten's virtual filesystem. Nothing is extracted to the web server at runtime. See [Asset Loading and Rendering](#asset-loading-and-rendering) for the full path.

### Page load and asset boot

```
  [1] GET /                 index.html  (loads neon-config.js -> db.js -> script.js)
        |
  [2] fetch config.json     -> multiplayer_url, legacy ws settings
        |
  [3] open IndexedDB        -> read /version; compare with data_version in script.js
        |
        +-- matches? -- yes --> skip download, use cached files
        |              no
        v
  [4] fetch data_<tier>.tar.gz.manifest   -> total size + chunk names
        |
  [5] fetch 00, 01, 02 ... NN (?v=data_version) with a progress bar
        |
  [6] gunzip each chunk -> write the file tree into Emscripten virtual FS
        |
  [7] cache the tree in IndexedDB; write /version = data_version
        |
  [8] instantiate solrally.js + solrally.wasm -> C++ main() -> in-game menus
```

### Build and asset pipeline

```
  SOURCE (tracked)              BUILD (gitignored)                SHIP (deployed)
  ----------------              ------------------                ---------------

  src/**  ---- CMake + Emscripten ---> cmake_build/Release/bin/ --+
  wasm/build_deps.sh --> wasm/prefix/ ----------------------------+--> finalize_build.sh
  CMakeLists.txt -------------------------------------------------+          |
                                                                             v
                                                  wasm/web/game/solrally.js
                                                  wasm/web/game/solrally.wasm

  raw pack (local only)         extract to data_<tier>/data/        pack_assets.sh
  stk-assets/karts, tracks, ------------------------------->        (256 / 512 / 1024 px)
  music, sfx, textures                                                    |
                                                                         v
                                       wasm/web/game/data_low/data/   (staging)
                                       wasm/web/game/data_mid/data/
                                       wasm/web/game/data_high/data/
                                                    |
                                  tracked data/ copied over last (wins conflicts)
                                                    |
                                                    v
                              data_<tier>.tar.gz.00 .. NN + .manifest   <-- deploy these
                                                    |
                                       bump data_version in script.js
                                                    |
                                                    v
                                      fresh IndexedDB cache on next load
```

### Room lifecycle (multiplayer)

```
  HOST BROWSER                    WORKER / RoomDurableObject            GUEST BROWSER
  ------------                    --------------------------------      -------------
  POST /api/rooms (track, tier, laps, seats, seed)
             -------------------> create room, store pinned config
                                  return CODE + host token
  <------------------------------ CODE + token
  show CODE in the in-game room    room state: [host]
                                                     GET /api/rooms/CODE  (guest)
                                                     <-- room info, no token
                                                     WS /ws?code,name,quality
                                                     -----------------------> join
                                   check quality == room tier
                                   add to roster; broadcast
  <------------------------------- roster ---------------------------> roster
  press Ready ------------------> mark ready; broadcast -------------> ready
  host Start -------------------> state = RACING; broadcast START ----> START
  both load pinned track / tier / seed
  WS pos, rot, speed -----------> relay -----------------------------> remote karts
  WS lap events ----------------> relay -----------------------------> lap UI
  finish -> WS result ----------> store + relay ---------------------> results screen
```

### Where state lives

```
  +----------------------------+---------------------------------------------------+
  | state                      | owner / storage                                   |
  +----------------------------+---------------------------------------------------+
  | physics, laps, AI, items   | each player's browser (local simulation)          |
  | settings, unlocked content | IndexedDB snapshot; devnet kart PDAs are source   |
  | wallet identity            | Privy or Seeker address; no private key in browser |
  | asset packs                | static host; cached in IndexedDB                  |
  | roster, ready, start       | Cloudflare Durable Object, one per room code      |
  | kart entitlement check     | Worker reads devnet PDAs before race start        |
  | agent arena runs           | in-memory state in the local Byte adapter         |
  | race results, leaderboard  | Neon Postgres (localStorage fallback)             |
  +----------------------------+---------------------------------------------------+
```

---

## Getting Started

### Prerequisites

- macOS or Linux with `bash`, `git`, `python3` and `curl`.
- For running an already-built copy: nothing else.
- For building the engine: the Emscripten SDK (installed by `wasm/get_emsdk.sh` into `~/emsdk`), CMake, and a C++ toolchain.
- For repacking assets: ImageMagick, `pngquant`, `vorbis-tools`, `advancecomp`, `libjpeg-progs` and `optipng`.
- For deploying your own multiplayer Worker: Node.js and `wrangler` with a Cloudflare account. This is optional; a Worker is already deployed.

Allow several GB of disk space for the SDK, the native dependency builds and the asset packs.

### Installation

```bash
git clone git@github.com:Jkiminza/solrally.git
cd solrally
git checkout neon
```

At this point you have the source, but no game binaries or data archives. Either build them ([Building from Source](#building-from-source)) or copy a known-good `wasm/web/game/` directory into place.

---

## Configuration

`wasm/web/config.json` is gitignored. Create it from the example:

```bash
cp wasm/web/config_example.json wasm/web/config.json
```

```json
{
  "ws_enabled": false,
  "ws_proxy": "wss://example.com/",
  "multiplayer_url": "https://solrally-multiplayer.jahnetkiminza.workers.dev"
}
```

- `ws_enabled` / `ws_proxy` are the legacy websocket proxy settings and can stay `false`.
- `multiplayer_url` is the base URL of the room Worker. Without it, multiplayer buttons report that the service is not configured.
- To run your own Worker, follow [Multiplayer](#multiplayer) and put your URL here.

The leaderboard connection is separate and also gitignored. If you have a Neon connection string, create `wasm/web/neon-config.js`:

```js
// Local-only credential. Never commit this file.
globalThis.__SOLRALLY_NEON_CONN = 'postgresql://<user>:<password>@<host>/<database>?sslmode=require';
```

`index.html` loads this file before `db.js`. Without it, the game still runs and saves leaderboard results locally.

---

## Running Locally

From the repository root:

```bash
python3 wasm/run_server.py 8000
```

Open <http://localhost:8000/>.

Do **not** open `index.html` directly as a file. The game needs `fetch`, WebAssembly and the `Cross-Origin-Opener-Policy: same-origin` / `Cross-Origin-Embedder-Policy: require-corp` headers that `run_server.py` adds. A different port can be passed as the first argument.

On the landing page, pick a texture quality and press **Start Game**. The first visit downloads and caches the selected archive; later visits load from IndexedDB. **Reset cache** is available if a stale archive is being reused.

To verify that the right engine files are being served:

```bash
curl -I http://localhost:8000/game/solrally.wasm
curl -s http://localhost:8000/config.json
```

For the local agent arena, run the adapter in a second terminal:

```bash
node byte-arena/server.mjs
```

It listens on <http://127.0.0.1:8787/> and is only a local test server. See [Solana Store, Identity, and Agents](#solana-store-identity-and-agents) for the Byte contract and Seeker settings.

---

## Building from Source

Run these from the repository root. Steps 1-4 produce the engine; step 5 produces the data archives.

```bash
# 1. Emscripten SDK (~/emsdk)
./wasm/get_emsdk.sh

# 2. Native libraries compiled to wasm32 (~30-60 min)
./wasm/build_deps.sh

# 3. Engine -> cmake_build/Release/bin/ Emscripten .js and .wasm output
./wasm/build.sh

# 4. Copy/rename to the shipped filenames and reapply the JS patches
./wasm/finalize_build.sh

# 5. Pack the asset tiers (needs a local asset pack; see below)
rm -f wasm/web/game/data_*.tar.gz.manifest
./wasm/pack_assets.sh /absolute/path/to/your/asset-pack

# 6. Serve
python3 wasm/run_server.py 8000
```

Notes:

- `build.sh` calls `finalize_build.sh` automatically. Running `finalize_build.sh` again is safe and is the correct way to re-patch a fresh Emscripten output. Do not use the old `wasm/rebuild.sh`.
- `finalize_build.sh` copies the Emscripten output to `wasm/web/game/solrally.js` and `solrally.wasm`, reapplies the websocket patches from `wasm/fragments/`, and keeps `wasmBinaryFile="solrally.wasm"`.
- The legacy `DATADIR` key in `index.html` is required by the compiled runtime. Leave it in place.
- `pack_assets.sh` takes the path to a raw asset pack. It calls a generator that lives outside this repository (`android/generate_assets.sh` on a developer machine). If `wasm/web/game/data_<tier>/data/` already exists, the generator is skipped and those trees are packed as-is.

---

## Working with Game Assets

### Where assets come from

The engine's built-in configuration, GUI, icons, skins and effects live in tracked `data/`. The large content pack - karts, tracks, models, music, sfx and shared textures - is **not** in this repo. Supply a compatible asset pack as a local path (or copy it to `stk-assets/` first) and pass that path to `pack_assets.sh`.

The packer expects this layout in the source pack:

```text
<your-asset-pack>/
  karts/
    <kart_id>/
      kart.xml
      <model>.spm            # or .b3d
      <texture>.png / .jpg
      <kart_id>_icon.png
      ...
  tracks/
    <track_id>/
      track.xml
      <scene>.spm / .b3d
      screenshot.jpg
      <texture>.png / .jpg
      ...
  library/
  models/
  music/
  sfx/
  textures/
```

`backup_tracks/` in a source pack is an archive and is **not** read by the packer. Copy any track you want to ship into the pack's `tracks/` directory first. `data/` from this repository is copied over the generated tree last, so files that exist in both places are taken from `data/`.

### Naming rules

- **Kart folder name** is the kart id used by the menus and configuration. Keep it lowercase and without spaces, e.g. `karts/tux/`.
- **Track folder name** is the track id, e.g. `tracks/abyss/`.
- `kart.xml` / `track.xml` contain the display name and reference the model, icon, sounds and textures. The `name` attribute is the human-readable name; the folder name is the id.
- **Texture filenames are case-sensitive and must match exactly** what `kart.xml`, `track.xml` and the `.spm`/`.b3d` model reference. The safest reskin is to overwrite the existing file with the same filename and the same pixel dimensions. If you rename a texture, you must also update the XML and the model's embedded texture name; the engine cannot load `.glb`, `.fbx` or `.obj` directly.
- Only `.spm` and `.b3d` models are supported. Audio should be `.ogg`; metadata is XML.
- For GUI icons, skins, `data/gfx/` effects and other files that also exist in the repository's `data/`, edit the copy in `data/` - that copy wins.

### Replacing textures on an existing kart

1. Find the current texture under the source pack's `karts/<kart_id>/` (or in `wasm/web/game/data_<tier>/data/karts/<kart_id>/` for an already-generated pack).
2. Replace the image bytes **without renaming the file** and keep its original dimensions.
3. If you edited the generated pack directly, copy the same change into all three tiers: `data_low`, `data_mid` and `data_high`.
4. Repack and bump the version (below).

### Adding a new kart or track

1. Create `karts/<new_id>/` in the source pack with `kart.xml`, a `.spm` or `.b3d` model, the icon and every texture the model references.
2. Create `tracks/<new_id>/` with `track.xml`, the scene model, `screenshot.jpg` and its textures.
3. Make sure every path inside the XML is relative to that folder and uses the exact filenames on disk.
4. Remove the generated data directories so the packer copies your new folders:
   ```bash
   rm -rf wasm/web/game/data_low wasm/web/game/data_mid wasm/web/game/data_high
   rm -f wasm/web/game/data_*.tar.gz.manifest
   ```
   Only do this when you are ready to regenerate from the source pack; any hand-placed files that exist only in the generated directories will be lost.
5. Repack and bump the version (below).

### Repacking after any asset change

```bash
# pack_assets.sh skips a tier when its .manifest still exists
rm -f wasm/web/game/data_*.tar.gz.manifest
./wasm/pack_assets.sh /absolute/path/to/your/asset-pack

# Invalidate the browser's IndexedDB cache
# edit `let data_version = 153;` near the top of wasm/web/script.js and increment it

python3 wasm/run_server.py 8000
```

The loader requests chunks as `data_<tier>.tar.gz.NN?v=<data_version>`. If you repack without bumping `data_version`, browsers may keep serving the old cached archive. If you replace landing-page images or the background video, also update their `?v=` query strings in `wasm/web/index.html` and `wasm/web/script.js`. If you change `wasm/web/game/kart_catalog.json`, bump its `?v=` query string as well (currently `?v=3`).

For deployment, copy `wasm/web/game/data_<tier>.tar.gz.NN` and the `.manifest` files. Do **not** copy the extracted `data_low/`, `data_mid/` or `data_high/` directories.

---

## Asset Loading and Rendering

Sol Rally does not ship assets as loose files that the browser requests one by one during a race. Large content is packed per quality tier, streamed once, unpacked into Emscripten's virtual filesystem, and cached in IndexedDB. The C++ engine then opens those files as if they were on a local disk.

### Runtime load path

```
  [landing page]  pick low / mid / high
         |
         v
  script.js compares IndexedDB /version with data_version (153)
         |
         +-- cache hit  --> use cached file tree
         |
         +-- cache miss --> fetch data_<tier>.tar.gz.manifest
                            fetch chunks 00..NN with ?v=data_version
                            gunzip each chunk
                            write karts/, tracks/, textures/, music/, sfx/ into virtual FS
                            store tree + /version in IndexedDB
         |
         v
  solrally.js instantiates solrally.wasm -> C++ main() -> menus -> race
```

| Stage | Code | Result |
| --- | --- | --- |
| Tier choice | `wasm/web/index.html`, `wasm/web/script.js` | Player picks the 256 / 512 / 1024 px pack |
| Cache check | `script.js` (`data_version`) | Skip download when IndexedDB already matches |
| Chunk fetch | `script.js` (`data_<tier>.tar.gz.NN?v=153`) | Progress bar while streaming ~20 MB chunks |
| Unpack | `script.js` + Emscripten FS | Files become visible to C++ at `data/` paths |
| Cache write | IndexedDB | Repeat loads start without a network content fetch |
| Launch | `solrally.js` + `solrally.wasm` | Engine boots against the virtual filesystem |

### Rendering path

```
  .spm / .b3d meshes + PNG/JPG textures   (virtual FS)
                    |
                    v
  Irrlicht-derived C++ renderer  -> WebGL draw calls
                    |
                    +-- GLSL shaders in data/shaders/ (night, bloom, particles, sky)
                    +-- GUI screens from data/gui/*.stkgui + skins in data/skins/
                    +-- remote karts from multiplayer.js state messages
                    v
  composited frame in the browser canvas
```

The renderer uploads textures from the virtual filesystem to the GPU and builds each scene from `track.xml`, `kart.xml` and their referenced models. Every player renders locally; the multiplayer Worker only sends kart transforms, laps and results, so remote karts are drawn from state messages rather than streamed geometry or video.

### Why this design

- **One download, many races.** A tier is fetched once and reused from IndexedDB until `data_version` changes.
- **Same content for everyone in a room.** Rooms pin both track and quality tier, preventing a guest from joining a race whose assets their browser never loaded.
- **No runtime extraction on the server.** The host serves static archives; the browser inflates them.
- **Cache correctness is explicit.** Editing art requires repacking, bumping `data_version`, and bumping the `?v=` string on landing-page images or `kart_catalog.json`.

See [Working with Game Assets](#working-with-game-assets) for the pack layout and [Build and asset pipeline](#build-and-asset-pipeline) for how archives are produced.

---

## Multiplayer

Multiplayer lives in the game's main menu (**Online Multiplayer**), not on the landing page. The top-level menu stays **Singleplayer** and **Online Multiplayer**; **Create** remains inside the online flow, and Lap Trial is a singleplayer mode.

The room screen lets you set your name, create a room (track, quality, laps, seats) or join by 5-character code, ready up, and start the race as host. The Worker pins the track, quality tier, lap count and seed for a room; joining with a different quality tier is rejected. The store entitlement check also runs here, so a locked kart cannot enter the race.

A room service is already deployed and its base URL is in `config_example.json`. The Worker source (`multiplayer/worker.js`, `multiplayer/wrangler.toml`) and its protocol notes are tracked in this repository. To host your own:

```bash
npm install -g wrangler
wrangler login
cd multiplayer
wrangler deploy
```

Put the resulting base URL into `wasm/web/config.json` as `multiplayer_url`. Free-plan Cloudflare accounts require `new_sqlite_classes = ["RoomDurableObject"]` in the migration.

---

## Solana Store, Identity, and Agents

The Solana pieces are deliberately split: the store and public identity work against devnet and are already used by the game, while the Seeker and Byte adapters are local-only additions that have not been deployed.

### Kart Market and devnet store

| Item | Value |
| --- | --- |
| Cluster | `devnet` (`https://api.devnet.solana.com`) |
| Catalog | `wasm/web/game/kart_catalog.json`, version `3` |
| Program ID | `3raqQWmXEpBKvjz21QTQQeTspxXHftnLuBg6jZ6GaoVP` |
| Store PDA | `5EREjkTqqSPykbzWVMrKk73Q7GpGTTS18DWueu4kS3pX` |
| Treasury PDA | `FyTgbSb6JZNhsaWXRdecUvh7CzhRPoW4teL8EC1jqjVL` |

| Kart | Engine ident | Price | Entitlement PDA |
| --- | --- | --- | --- |
| Sonic | `emule` | Free | - |
| Havoc | `newkart3` | Free | - |
| Kiki | `newkart4` | 0.005 SOL | `DZ2J3JsASRKhV1SzpoX5k5BLh36Jy6ptggqy6jUTpyAv` |
| Rabbi | `newkart5` | 0.005 SOL | `4g4CsZNVa6x9UZsYxHkXoUfBfH329vFVsiMVJNJwBiq9` |
| Nitro | `newkart6` | Free | - |
| Phantom | `newkart7` | 0.005 SOL | `3NGT6rtpmcanR3kWo6eDDs8pHP6kPRuwhfFPZsnHqFS6` |
| Foxy | `piratefox` | Free | - |

The store is reachable from inside the game only. `wasm/web/kart-store.html` is an embedded checkout surface, not a landing-page destination; no `/kart-store.html` link is rendered in the game shell. Unlocks are cosmetic: every kart uses the same physics values, so a paid kart never handles better than a free one. The Worker reads the entitlement snapshot before a race and rejects a locked kart (an unpaid Kiki is answered with `403` and "That kart is locked. Unlock it in the kart store first.").

### Privy identity

`wasm/web/privy-auth.js`, `privy-config.js`, `login.html` and `login-callback.html` provide public sign-up/sign-in. The public build relays Neon Auth through the same-origin Vercel function in `wasm/vercel/api/auth.js`, so the browser never receives the Privy app secret. If the relay is unavailable, the game falls back to local accounts. The Neon connection string in `neon-config.js` is a separate, deliberate local exception and must stay gitignored.

### Solana Seeker hook (local only)

`wasm/web/seeker.js` registers Seeker Connect as a Wallet Standard wallet and exposes `globalThis.__solrallySeeker`. The Kart Market has a **Connect Seeker** button; a connected Seeker address is fed into the same entitlement snapshot used by Privy, so the devnet PDA checks work for either identity. Defaults are relay `relay.solanamobile.com` and chain `solana:devnet`; override them with `?seekerRelay=`, `?seekerChain=`, `__SOLRALLY_SEEKER_RELAY` or `__SOLRALLY_SEEKER_CHAIN`. `wasm/web/SEEKER.md` has the full contract.

The native Android path is only a bridge contract: `android/src/main/java/SolrallySeekerBridge.java` and `SuperTuxKartActivity.attachSeekerBridge(WebView)`. It is not built because the Kotlin Seeker SDK needs compileSdk 36, AGP 8.9.1 and Kotlin 2.0. No Seeker file is on the live site.

### Byte Arena adapter (local only)

`byte-arena/server.mjs` is a Node HTTP adapter on `127.0.0.1:8787` that implements the Byte game contract in `byte-arena/BYTE_GAME.md`: one create-or-join call, side-effect-free state reads, four discrete actions (`drive`, `boost`, `draft`, `wait`), a shared `world.id`, and a sticky finish with server-scored position and points. `byte-arena/watch.html` is the spectator page and keeps the Byte `frame-ancestors` header. Run `node byte-arena/test.mjs` for the 32 local checks.

Byte only accepts a public HTTPS origin and an upload token from `/games`, so the manifest still points at localhost and the game has not been uploaded. No entry fees, staking, tokens or entitlements are wired into this adapter. The review in `validation-agent-staking-arena-20261126.html` says **PIVOT, not GO**: build the free, verifiable arena first, then consider escrow. See `byte-arena/README.md` for the exact endpoints and the later upload steps.

---

## Leaderboard and Accounts

`wasm/web/db.js` exposes the small JS API used by the in-game leaderboard and account screens through `src/utils/night_bridge.cpp`.

- Lap records are written to a `race_results` table via the Neon serverless HTTP driver.
- Guest laps are recorded, but filtered out of the public leaderboard display.
- If no connection string is configured, writes fall back to `localStorage` and the game shows the local list.
- Local development with a configured connection uses Neon Auth directly.
- The public build relays registration and sign-in through a same-origin Vercel function, so no credential is shipped to the browser.
- If that relay is unavailable, registration and sign-in fall back to browser storage.
- The nickname used for records is stored locally as well.

The credential is injected at runtime by the gitignored `wasm/web/neon-config.js`. Never commit it. If a credential is ever committed, rotate it immediately and remove it from git history.

---

## Testing

- **Single player:** start a race, drive, finish a lap, check that the timer and leaderboard update.
- **Two-tab multiplayer:** open two tabs, create a room in one, join with the code in the other, ready up, start, and confirm both show the same track and moving remote karts.
- **Quality mismatch:** create a room on one tier and join from a browser using another; the join should be rejected with a message.
- **Kart Market:** open it from inside the game, confirm seven cards, no `/kart-store.html` link in the shell, and that checkout embeds with `credentialless`. An unpaid locked kart is rejected by the Worker.
- **Byte adapter:** `node byte-arena/test.mjs` runs 32 local checks (create/join, token auth, stale turns, four actions, shared world, sticky finish, results). No network or deploy is used.
- **Seeker hook:** `node wasm/web/seeker.test.mjs` runs 4 local checks for the bridge and address snapshot. A desktop browser with no Seeker wallet is expected to report "not available".
- **Asset cache:** change an image, repack, bump `data_version`, reload and confirm the new image appears.
- **PO files:** `msgfmt --check -o /dev/null data/po/<lang>.po` can be used to validate translations.
- **Live-vs-local check:** the production page still references `script.js?v=168` and does not load `seeker.js`; the local page references `script.js?v=169`.

There is no automated suite for the full game engine yet; the Byte and Seeker checks are standalone Node scripts.

---

## Deployment

The site is static. Serve `wasm/web/` with a host that can be configured to send:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

`wasm/vercel.json` contains the header configuration used for Vercel. If you deploy with Vercel from this repository, use `wasm/` as the project root. No deployment command is run by the build scripts.

Game pages keep `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`; `/kart-store.html` is exempt so the embedded checkout iframe can load. The most recent production deploy was `f73e9b8`; the Byte and Seeker commits were not deployed, and the Worker was not redeployed for them. A future Byte upload needs a public HTTPS origin plus a Byte token, and must keep the spectator page's `frame-ancestors https://app.bytearena.fun` header.

Keep these local-only files out of commits (they are gitignored or outside the repo):

- `wasm/web/config.json`
- `wasm/web/neon-config.js`
- `wasm/web/game/` build outputs
- the raw asset pack and any local Worker deployment state (`multiplayer/` source is tracked)

---

## Project Structure

### Repository root

```text
solrally/                          branch: neon
|
+-- .github/                       GitHub collaboration templates
|   +-- ISSUE_TEMPLATE.md          new-issue skeleton
|   +-- PULL_REQUEST_TEMPLATE.md   pull-request checklist
+-- .gitignore                     files git must not track
+-- .vercelignore                  files excluded from a Vercel upload
+-- android/                       tracked Seeker WebView bridge classes
+-- Brewfile                       macOS dev tools (Homebrew)
+-- byte-arena/                    local Byte agent adapter + game manifest
+-- CHANGELOG.md                   release notes
+-- CMakeLists.txt                 top-level build: engine, WASM target, link flags
+-- INSTALL.md                     upstream build/install notes
+-- kart_reskin_refs/               kart art references and comparison sheets
+-- multiplayer/                   tracked Cloudflare Worker + room protocol
+-- NETWORKING.md                  upstream networking notes
+-- README.md                      this file
+-- sources.cmake                  extra source-file list included by CMake
+-- validation-agent-staking-arena-20261126.html   staking review (PIVOT, not GO)
+-- data/                          built-in game data ..................... (A)
+-- src/                           C++ engine source ...................... (B)
+-- wasm/                          build scripts + static site ............ (C)
```

### (A) `data/` - built-in data shipped from git

```text
data/
+-- stk_config.xml                 master config: physics, difficulty, kart list
+-- kart_characteristics.xml       per-kart handling values
+-- items.xml                      item boxes and powerup definitions
+-- powerup.xml                    powerup behaviour
+-- achievements.xml               achievement definitions
+-- tips.xml                       loading-screen tips
+-- localized_name.tsv             translated proper names
+-- country_names.tsv              country names
+-- graphical_restrictions.xml     GPU feature gating / fallback rules
+-- cacert.pem                     CA bundle for the legacy network code
+-- CREDITS                        upstream data credits
+-- thaidict.txt, emoji_used.txt   text and emoji helper data
+-- optimize_data.sh               image/audio optimisation helper
+-- challenges/                    *.challenge  story-mode unlock scripts
+-- grandprix/                     *.grandprix, *.tutorial  GP definitions
+-- gfx/                           *.xml  particle and effect emitters
+-- gamerzilla/                    achievement icons
+-- gui/
|   +-- screens/                   *.stkgui  main menu, race, room, leaderboard layouts
|   +-- dialogs/                   *.stkgui  modal dialogs, incl. touch controls
|   +-- icons/                     menu/item/kart icons (*.png), materials.xml
+-- po/                            *.po translations + update/extract scripts
+-- replay/                        bundled ghost replays
+-- shaders/
|   +-- *.frag / *.vert / *.comp   GLSL shaders (night, bloom, particles, sky)
|   +-- ge_shaders/                geometry-engine shaders (spm, skybox, grass)
|   +-- irrlicht/                  fixed-pipeline fallback shaders
|   +-- utils/                     shared GLSL include snippets
+-- skins/
|   +-- cartoon/                   themed cartoon GUI skin + its icons/fonts
|   +-- cartoon-coal/ ...          cartoon colour variants
|   +-- classic/, classic-*/       classic GUI skins and variants
|   +-- common/                    shared panels, buttons, arrows, dialogs
+-- ttf/                           bundled fonts (*.ttf, *.otf)
```

### (B) `src/` - C++ engine

```text
src/
+-- main.cpp                       entry point; boots engine and JS bridges
+-- main_loop.cpp / .hpp           frame loop: update then render
+-- main_android.cpp               Android entry (unused in the web build)
+-- Doxyfile, Doxyfile_Win         API documentation config
+-- achievements/                  achievement tracking + web status bridge
+-- addons/                        add-on and news management (inert on web)
+-- animations/                    cutscene / IPO animation curves
+-- audio/                         OpenAL sound, OGG music, dummy fallbacks
+-- challenges/                    story-mode unlock logic
+-- config/                        saved users, settings, player profiles
+-- font/                          TTF font loading and text drawing
+-- graphics/                      renderer, materials, mesh loaders, camera/
+-- guiengine/                     widget toolkit that reads data/gui/*.stkgui
+-- input/                         keyboard, gamepad and touch device drivers
+-- io/                            file/stream layer over Emscripten IDBFS
+-- items/                         powerups, projectiles, item boxes
+-- karts/                         kart physics, control, AI, model loading
+-- modes/                         race, grand prix, battle, overworld modes
+-- network/                       legacy networking stack (mostly unused on web)
+-- online/                        legacy online profile stubs (inert on web)
+-- physics/                       vehicle physics and collision
+-- race/                          race state, laps, timing, results
+-- replay/                        ghost recording and playback
+-- scriptengine/                  embedded script binding layer
+-- states_screens/                every in-game menu and screen
+-- tips/                          tip-of-the-day screen
+-- tracks/                        track loading, graph, scene primitives
+-- utils/                         shared helpers and the JS bridges

Key files you will touch most:
    utils/multiplayer_bridge.cpp/.hpp        C++ <-> JS room API (globalThis.solrallyMp)
    utils/night_bridge.cpp/.hpp              C++ <-> JS leaderboard/account API
    states_screens/multiplayer_room.cpp/.hpp in-game create/join/roster screen
    states_screens/night_leaderboard.cpp/.hpp in-game leaderboard screen
    graphics/b3d_mesh_loader.cpp/.hpp        .b3d model loader
    graphics/irr_driver.cpp/.hpp             renderer entry point
    config/user_config.cpp/.hpp              settings saved into IDBFS
```

### (C) `wasm/` - build scripts and web site

```text
wasm/
+-- .gitignore                     ignores build/, prefix/, emsdk/, web/game/, web/config.json
+-- README.md                      upstream WASM port notes
+-- get_emsdk.sh                   installs Emscripten SDK into ~/emsdk
+-- build_deps.sh                  builds zlib/png/jpeg/ogg/etc into wasm/prefix
+-- build.sh                       configures + compiles engine; calls finalize_build.sh
+-- finalize_build.sh              copies raw build to shipped names, re-patches JS
+-- rebuild.sh                     legacy helper - do not use
+-- pack_assets.sh                 packs the three data tiers + manifests
+-- patch_js.py                    applies fragments/ to the generated JS
+-- run_server.py                  local server: COOP/COEP/CORP + no-cache
+-- serve.py                       alternate simple server helper
+-- deploy_vercel.py               optional Vercel upload helper (not run by builds)
+-- build_detached.py              detached-worktree build helper
+-- vercel.json                    Vercel header configuration
+-- vercel/api/auth.js             same-origin Neon Auth relay for the public build
+-- fragments/
|   +-- fix_webgl.js               WebGL / GL driver patch
|   +-- patch_ws.js                websocket patch
|   +-- force_wsproxy.js           forces proxy path for legacy networking
+-- web/                           the static site root ................ (C1)

(C1) wasm/web/  (served directly)
    index.html                     landing page; loads neon-config.js -> db.js -> script.js
    script.js                      loader: config, IDB cache, chunk download, launch (data_version 153)
    multiplayer.js                 room client: HTTP create/join + WS state relay
    privy-auth.js, privy-config.js Privy browser auth (public values only)
    privy-login.js, login.html,    sign-in UI and OAuth callback
    login-callback.html
    db.js, leaderboard.js          leaderboard/account bridge (Neon HTTP/relay or localStorage)
    kart-store.html, kart-store.js in-game Kart Market + devnet checkout iframe
    seeker.js, seeker.test.mjs     Solana Seeker hook + local checks
    SEEKER.md, AUTH_PLAN.md        integration notes
    kart-icons/                    seven branded kart icons
    config_example.json            template -> config.json (gitignored)
    config.json                    local config, you create it (gitignored)
    neon-config.js                 local credential, you create it (gitignored)
    _headers                       static-host header rules
    404.html                       static-host 404 page
    favicon.ico, solrally_64.png   favicons
    rally_bg.mp4                   looping landing-page background video
    nav_home.png, nav_modes.png,   top pill navigation art
    nav_tracks.png, nav_about.png
    orange_framed.png,             decorative panels
    own_the_track.png
    images/                        kart/track thumbnails and hero art
        hero.jpg, bonk.png, jupiter.png, sol.png, validator.png
        karts/                     kart portrait PNGs
        tracks/                    track screenshot JPGs
    game/                          GENERATED, gitignored .............. (C2)

(C2) wasm/web/game/  (generated - NOT in the repository)
    solrally.js                    patched Emscripten loader glue
    solrally.wasm                  compiled engine (~15 MB)
    solrally.worker.js             optional worker (only if the build emits one)
    data_low.tar.gz.00 .. NN       256 px tier chunks (~20 MB each)
    data_low.tar.gz.manifest       chunk count + total byte size
    data_mid.tar.gz.00 .. NN       512 px tier chunks
    data_mid.tar.gz.manifest
    data_high.tar.gz.00 .. NN      1024 px tier chunks
    data_high.tar.gz.manifest
    data_low/, data_mid/, data_high/   extracted staging trees - do not deploy
```

### Local-only directories (exist on a developer machine, never pushed)

```text
<repo>/android/generate_assets.sh   raw-pack -> data_<tier>/data/ generator
<repo>/stk-assets/                  raw karts, tracks, music, sfx, textures
<repo>/cmake_build/                 native build output
wasm/build/, wasm/prefix/           dependency sources and installed libraries
~/emsdk/                            Emscripten SDK
```

The Worker source itself is tracked in `multiplayer/`; only your deployment state is outside the repo. The Byte adapter is tracked in `byte-arena/`, but its arena state is in-memory and local.

---

## Roadmap

- Add real live staking only after race results are server-verified, escrow is capped and opt-in, a dispute window exists, and the go gates in `validation-agent-staking-arena-20261126.html` are met.
- Add a peer-to-peer shop for karts and items after the catalog has server-side ownership checks.
- Onboard more chains beyond Solana devnet for identity and payments.
- Upload the Byte game to a public HTTPS origin with a Byte token, keeping the spectator frame header.
- Finish the native Seeker Kotlin path by upgrading the Android toolchain to compileSdk 36, AGP 8.9.1 and Kotlin 2.0.
- Finish visual fidelity of custom karts and characters by adding real `.spm`/`.b3d` models built with a model exporter.
- Reduce the size of the high-quality archive and improve first-load time.
- Add automated smoke tests for the loader, room flow, store checkout and agent arena.
- Improve touch controls and small-screen layout further.
- Add an in-game way to change the multiplayer Worker URL.

---

## Known Limitations

- A fresh clone will not run until the WASM engine and data archives are built or copied in.
- Texture-only reskins cannot change a character's shape; new geometry requires a model exporter.
- Kart unlocks are cosmetic and use identical stats; there are no new kart/driver meshes.
- The store is devnet-only. There is no mainnet payment, live staking, P2P shop or multi-chain support yet.
- The Seeker hook and Byte adapter are local-only; neither is deployed, and desktop browsers will not find a Seeker wallet.
- Native Android Seeker Connect is a bridge contract only, not a compiled Kotlin flow.
- Byte agents are scored on a deterministic grid by the local server, not by real physics replays, so results are not verifiable for money.
- The three quality tiers can contain different track sets. Rooms therefore lock both track and quality.
- The legacy websocket proxy settings are kept for compatibility but are not needed by the room service.
- Some upstream online-account screens in the C++ GUI are inert in the web build.

---

## Contributing

Work on the `neon` branch. Keep user-facing text branded as Sol Rally, do not commit local config or credentials, and repack assets with a bumped `data_version` when content changes. Please describe which quality tiers you repacked in the pull request.

---

## Acknowledgements

- The Emscripten project and the Cloudflare Workers platform.
- The original open-source kart racing engine this project was ported from.
- Everyone who supplied kart, track, music and texture assets.

---

## License

License files are not included in this repository snapshot. The C++ engine is derived from an open-source kart racing project and its upstream terms still apply to that code. Ask the maintainer before redistributing or relicensing any part of this project.
