# Sol Rally

> A themed 3D kart racer that runs in the browser, with real-time rooms and an optional online leaderboard.

Sol Rally is a C++/Irrlicht kart racing game cross-compiled to WebAssembly. The landing page, game UI, icons, skins and track art are themed for Sol Rally. The game streams its asset packs into the browser in the background, caches them in IndexedDB, and can run a full race without a game server.

This README describes what is actually in the repository today.

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Current Status](#current-status)
- [Architecture](#architecture)
- [Getting Started](#getting-started)
- [Configuration](#configuration)
- [Running Locally](#running-locally)
- [Building from Source](#building-from-source)
- [Working with Game Assets](#working-with-game-assets)
- [Multiplayer](#multiplayer)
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

The repository has three parts:

1. **The game engine** in `src/` — C++ physics, AI, items, tracks, karts and the in-game GUI.
2. **The web build** in `wasm/` — Emscripten build scripts, JS patches, the landing page, the loader and the generated game files.
3. **The multiplayer service** in `multiplayer/` — a Cloudflare Worker with one Durable Object per room.

A fresh clone does **not** contain the compiled WASM engine or the packed asset archives. They are gitignored build outputs. You must build them or copy them in from an existing build before the game will start. Steps are below.

### What runs today

| Component | State |
| --- | --- |
| C++ engine compiled to `wasm32` | Working |
| WebGL rendering, audio, input, saved settings | Working |
| Low / mid / high asset tiers, 20 MB chunked download with progress | Working |
| IndexedDB cache for assets and saves | Working |
| Sol Rally landing page, top navigation, vertical pills, themed panels and item icons | Working |
| Mobile-friendly landing page and touch driving controls | Working |
| In-game multiplayer room screen and remote karts | Working |
| Cloudflare Worker room service | Deployed and working |
| Online leaderboard backed by Neon Postgres | Working |
| Guest lap recording | Working; guest laps are stored but hidden from the public board |
| Custom kart/character **models** | Not implemented; shipped reskins are texture-only |

---

## Features

### Implemented

- **Full kart racing in the browser.** Physics, AI opponents, item boxes, laps, results, replay data and audio.
- **Sol Rally presentation.** Themed landing page with looping background video, top pill navigation, vertical pills, transparent panels, orange outlines, 3-per-row track grid, themed GUI skins, icons and effects.
- **Quality tiers.** Low (256 px textures), mid (512 px) and high (1024 px) packs are packed separately; the player picks one on the landing page.
- **Fast repeat loads.** Assets and saves are cached in IndexedDB; a version key in `wasm/web/script.js` invalidates the cache when assets change.
- **Touch controls.** The landing page scrolls on small screens so **Start Game** stays reachable, and driving controls are available on phones.
- **Real-time multiplayer.** Create or join a room by code, see the roster, ready up, and let the host start a race. A room pins its track, quality tier, lap count and seed so everyone loads the same content.
- **Online leaderboard.** Race records go to a Neon Postgres table through a small JS bridge. If the database is not configured, results fall back to local storage.
- **Local development server** that sends the COOP/COEP/CORP headers WebAssembly needs.

### Not implemented

- New kart/driver geometry. Reskins shipped so far replace textures on existing models; the engine only loads `.spm` and `.b3d` models.
- Native desktop/mobile packaging. The supported target is the browser build.

---

## Current Status

- The game has been played end to end in two browser tabs at the same time: room created, second player joined, both readied, host started, both entered the same track, and remote kart state was received.
- A mismatched quality tier is rejected on join with a clear message.
- The leaderboard screen can read and write records when a Neon connection is configured.
- The shipped version identifier is `98` in `wasm/web/script.js`, and the high/mid/low archives were repacked for that version.
- The `neon` branch is the release branch. The default branch is not used for this build.

---

## Architecture

```text
Browser
  index.html  ->  config.json  ->  script.js (loader)
                                  |-- game/solrally.js + solrally.wasm (engine)
                                  |-- game/data_low|mid|high.tar.gz.* (assets)
                                  |-- multiplayer.js (room client)
                                  `-- db.js + neon-config.js (leaderboard)

C++ engine  <-- globalThis.solrallyMp / leaderboard bridge -->  JS bridges

multiplayer.js  <-- WebSocket/HTTP -->  Cloudflare Worker  -->  RoomDurableObject
db.js           <-- HTTP SQL ------->  Neon Postgres
```

The room service relays player transforms and lap events. It does not own the race simulation; each browser runs its own copy of the game and draws remote karts from the states it receives.

The loader downloads the selected data archive in numbered 20 MB chunks with a manifest, inflates it, and writes the files into Emscripten's virtual filesystem. Nothing is extracted to the web server at runtime.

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

---

## Building from Source

Run these from the repository root. Steps 1–4 produce the engine; step 5 produces the data archives.

```bash
# 1. Emscripten SDK (~/emsdk)
./wasm/get_emsdk.sh

# 2. Native libraries compiled to wasm32 (~30–60 min)
./wasm/build_deps.sh

# 3. Engine -> cmake_build/Release/bin/ Emscripten .js and .wasm output
./wasm/build.sh

# 4. Copy/rename to the shipped filenames and reapply the JS patches
./wasm/finalize_build.sh

# 5. Pack the asset tiers (needs an asset pack; see below)
rm -f wasm/web/game/data_*.tar.gz.manifest
./wasm/pack_assets.sh stk-assets

# 6. Serve
python3 wasm/run_server.py 8000
```

Notes:

- `build.sh` calls `finalize_build.sh` automatically. Running `finalize_build.sh` again is safe and is the correct way to re-patch a fresh Emscripten output. Do not use the old `wasm/rebuild.sh`.
- `finalize_build.sh` copies the Emscripten output to `wasm/web/game/solrally.js` and `solrally.wasm`, reapplies the websocket patches from `wasm/fragments/`, and keeps `wasmBinaryFile="solrally.wasm"`.
- The legacy `DATADIR` key in `index.html` is required by the compiled runtime. Leave it in place.
- The generator reads an asset pack from the path you pass to `pack_assets.sh`. It can be inside the repo (`stk-assets`) or an absolute path outside it.

---

## Working with Game Assets

### Where assets come from

The engine's built-in configuration, GUI, icons, skins and effects live in tracked `data/`. The large content pack — karts, tracks, models, music, sfx and shared textures — is **not** in this repo. Supply an STK-compatible asset pack in `stk-assets/` (or pass another path to `pack_assets.sh`).

The packer (`wasm/pack_assets.sh` calling `android/generate_assets.sh`) expects this layout:

```text
stk-assets/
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

`stk-assets/backup_tracks/` is an archive and is **not** read by the packer. Copy any track you want to ship into `stk-assets/tracks/` first. `data/` from the repository is copied over the generated tree last, so files that exist in both places are taken from `data/`.

### Naming rules

- **Kart folder name** is the kart id used by the menus and configuration. Keep it lowercase and without spaces, e.g. `stk-assets/karts/tux/`.
- **Track folder name** is the track id, e.g. `stk-assets/tracks/abyss/`.
- `kart.xml` / `track.xml` contain the display name and reference the model, icon, sounds and textures. The `name` attribute is the human-readable name; the folder name is the id.
- **Texture filenames are case-sensitive and must match exactly** what `kart.xml`, `track.xml` and the `.spm`/`.b3d` model reference. The safest reskin is to overwrite the existing file with the same filename and the same pixel dimensions. If you rename a texture, you must also update the XML and the model's embedded texture name; the engine cannot load `.glb`, `.fbx` or `.obj` directly.
- Only `.spm` and `.b3d` models are supported. Audio should be `.ogg`; metadata is XML.
- For GUI icons, skins, `data/gfx/` effects and other files that also exist in the repository's `data/`, edit the copy in `data/` — that copy wins.

### Replacing textures on an existing kart

1. Find the current texture under `stk-assets/karts/<kart_id>/` (or in `wasm/web/game/data_<tier>/data/karts/<kart_id>/` for the already-generated pack).
2. Replace the image bytes **without renaming the file** and keep its original dimensions.
3. If you edited the generated pack directly, copy the same change into all three tiers: `data_low`, `data_mid` and `data_high`.
4. Repack and bump the version (below).

### Adding a new kart or track

1. Create `stk-assets/karts/<new_id>/` with `kart.xml`, a `.spm` or `.b3d` model, the icon and every texture the model references.
2. Create `stk-assets/tracks/<new_id>/` with `track.xml`, the scene model, `screenshot.jpg` and its textures.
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
./wasm/pack_assets.sh stk-assets

# Invalidate the browser's IndexedDB cache
# edit `let data_version = 98;` near the top of wasm/web/script.js and increment it

python3 wasm/run_server.py 8000
```

The loader requests chunks as `data_<tier>.tar.gz.NN?v=<data_version>`. If you repack without bumping `data_version`, browsers may keep serving the old cached archive. If you replace landing-page images or the background video, also update their `?v=` query strings in `wasm/web/index.html` and `wasm/web/script.js`.

For deployment, copy `wasm/web/game/data_<tier>.tar.gz.NN` and the `.manifest` files. Do **not** copy the extracted `data_low/`, `data_mid/` or `data_high/` directories.

---

## Multiplayer

Multiplayer lives in the game's main menu (**Online Multiplayer**), not on the landing page.

The room screen lets you set your name, create a room (track, quality, laps, seats) or join by 5-character code, ready up, and start the race as host. The Worker pins the track, quality tier, lap count and seed for a room; joining with a different quality tier is rejected.

The service is a Cloudflare Worker with a `RoomDurableObject` per room. To run your own:

```bash
npm install -g wrangler
wrangler login
cd multiplayer
wrangler deploy
```

Put the resulting base URL into `wasm/web/config.json` as `multiplayer_url`. See `multiplayer/README.md` for the wire protocol and `wrangler.toml` for the Durable Object binding. Free-plan Cloudflare accounts require `new_sqlite_classes = ["RoomDurableObject"]` in the migration.

---

## Leaderboard and Accounts

`wasm/web/db.js` exposes the small JS API used by the in-game leaderboard and account screens through `src/utils/night_bridge.cpp`.

- Lap records are written to a `race_results` table via the Neon serverless HTTP driver.
- Guest laps are recorded, but filtered out of the public leaderboard display.
- If no connection string is configured, writes fall back to `localStorage` and the game shows the local list.
- The nickname used for records is stored locally as well.

The credential is injected at runtime by the gitignored `wasm/web/neon-config.js`. Never commit it. If a credential is ever committed, rotate it immediately and remove it from git history.

---

## Testing

- **Single player:** start a race, drive, finish a lap, check that the timer and leaderboard update.
- **Two-tab multiplayer:** open two tabs, create a room in one, join with the code in the other, ready up, start, and confirm both show the same track and moving remote karts.
- **Quality mismatch:** create a room on one tier and join from a browser using another; the join should be rejected with a message.
- **Asset cache:** change an image, repack, bump `data_version`, reload and confirm the new image appears.
- **PO files:** `msgfmt --check -o /dev/null data/po/<lang>.po` can be used to validate translations.

There is no automated test suite in the repository yet.

---

## Deployment

The site is static. Serve `wasm/web/` with a host that can be configured to send:

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

`wasm/vercel.json` contains the header configuration used for Vercel. If you deploy with Vercel from this repository, use `wasm/` as the project root. No deployment command is run by the build scripts.

Keep these gitignored/local-only files out of commits:

- `wasm/web/config.json`
- `wasm/web/neon-config.js`
- `wasm/web/game/` build outputs

---

## Project Structure

```text
data/                     built-in config, GUI, icons, skins, effects, translations
src/                      C++ game engine and GUI screens
  utils/multiplayer_bridge.*   C++ <-> JS room bridge
  utils/night_bridge.*         C++ <-> JS leaderboard bridge
  states_screens/multiplayer_room.*  in-game room screen
wasm/
  build.sh, build_deps.sh, get_emsdk.sh, finalize_build.sh
  pack_assets.sh            generates and packs the three data tiers
  patch_js.py, fragments/   patches applied to generated JS
  run_server.py             local server with COOP/COEP headers
  web/                      site root, loader, config, landing media, game files
multiplayer/               Worker, Durable Object and wrangler config
android/generate_assets.sh asset pack generator used by pack_assets.sh
stk-assets/                local, untracked asset pack supplied by the developer
```

---

## Roadmap

- Finish visual fidelity of custom karts and characters by adding real `.spm`/`.b3d` models built with a model exporter.
- Reduce the size of the high-quality archive and improve first-load time.
- Add automated smoke tests for the loader and room flow.
- Improve touch controls and small-screen layout further.
- Add an in-game way to change the multiplayer Worker URL.

---

## Known Limitations

- A fresh clone will not run until the WASM engine and data archives are built or copied in.
- Texture-only reskins cannot change a character's shape; new geometry requires a model exporter.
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
