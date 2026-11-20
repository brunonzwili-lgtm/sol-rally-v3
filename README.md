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

There are three tracked areas in this repository:

1. `src/` - the C++ game engine (physics, AI, items, tracks, karts, in-game GUI).
2. `data/` - built-in configuration, GUI layouts, icons, skins, shaders and translations.
3. `wasm/` - the Emscripten build scripts and the static web site in `wasm/web/`.

Two more things are needed for a complete setup, but they are **not** in this repository: a raw asset pack (karts, tracks, music, textures) and the multiplayer Worker source. The Worker is already deployed and is reached by URL. A fresh clone therefore has no compiled WASM engine and no packed asset archives - those are gitignored build outputs you must build or copy in.

```
  +---------------------- THIS REPOSITORY (tracked) -----------------------+
  |                                                                        |
  |  src/          C++ engine + in-game screens                             |
  |  data/         built-in config, GUI, skins, shaders, translations       |
  |  wasm/         build scripts + the static site in wasm/web/             |
  |  .github/      issue and pull-request templates                         |
  |  root docs     README, INSTALL, NETWORKING, CHANGELOG, CMakeLists.txt   |
  +------------------------------------------------------------------------+
                                    |
                                    | consumes (by URL / local path)
                                    v
  +-------------------- EXTERNAL / LOCAL-ONLY (not tracked) ----------------+
  |  asset pack       raw karts, tracks, music, textures you supply         |
  |  Worker source    Cloudflare Worker + Durable Object, deployed separately|
  |  build output     cmake_build/, wasm/web/game/, wasm/prefix/, ~/emsdk    |
  +------------------------------------------------------------------------+
```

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
  LAYER 3   EXTERNAL SERVICES            deployed separately; source not in this repo
            +------------------v---------+  +-------------------------------+
            | Cloudflare Worker          |  | Neon Postgres                 |
            | RoomDurableObject / room   |  | race_results table            |
            | HTTP create/join + WS relay|  | leaderboard + account state   |
            +----------------------------+  +-------------------------------+
```

The room service relays player transforms and lap events. It does not own the race simulation; each browser runs its own copy of the game and draws remote karts from the states it receives.

The loader downloads the selected data archive in numbered 20 MB chunks with a manifest, inflates it, and writes the files into Emscripten's virtual filesystem. Nothing is extracted to the web server at runtime.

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
  | settings, unlocked content | IndexedDB in each browser                         |
  | asset packs                | static host; cached in IndexedDB                  |
  | roster, ready, start       | Cloudflare Durable Object, one per room code      |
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
# edit `let data_version = 98;` near the top of wasm/web/script.js and increment it

python3 wasm/run_server.py 8000
```

The loader requests chunks as `data_<tier>.tar.gz.NN?v=<data_version>`. If you repack without bumping `data_version`, browsers may keep serving the old cached archive. If you replace landing-page images or the background video, also update their `?v=` query strings in `wasm/web/index.html` and `wasm/web/script.js`.

For deployment, copy `wasm/web/game/data_<tier>.tar.gz.NN` and the `.manifest` files. Do **not** copy the extracted `data_low/`, `data_mid/` or `data_high/` directories.

---

## Multiplayer

Multiplayer lives in the game's main menu (**Online Multiplayer**), not on the landing page.

The room screen lets you set your name, create a room (track, quality, laps, seats) or join by 5-character code, ready up, and start the race as host. The Worker pins the track, quality tier, lap count and seed for a room; joining with a different quality tier is rejected.

A room service is already deployed and its base URL is in `config_example.json`. The Worker source (`worker.js`, `wrangler.toml`) and its protocol notes are kept outside this repository; ask the maintainer for that directory if you need to host your own. Once you have it:

```bash
npm install -g wrangler
wrangler login
cd multiplayer
wrangler deploy
```

Put the resulting base URL into `wasm/web/config.json` as `multiplayer_url`. Free-plan Cloudflare accounts require `new_sqlite_classes = ["RoomDurableObject"]` in the migration.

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

Keep these local-only files out of commits (they are gitignored or outside the repo):

- `wasm/web/config.json`
- `wasm/web/neon-config.js`
- `wasm/web/game/` build outputs
- the raw asset pack and the Worker source directory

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
+-- Brewfile                       macOS dev tools (Homebrew)
+-- CHANGELOG.md                   release notes
+-- CMakeLists.txt                 top-level build: engine, WASM target, link flags
+-- INSTALL.md                     upstream build/install notes
+-- NETWORKING.md                  upstream networking notes
+-- README.md                      this file
+-- sources.cmake                  extra source-file list included by CMake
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
    script.js                      loader: config, IDB cache, chunk download, launch
    multiplayer.js                 room client: HTTP create/join + WS state relay
    db.js                          leaderboard/account bridge (Neon HTTP/relay or localStorage)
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
<repo>/multiplayer/worker.js        Cloudflare Worker + RoomDurableObject
<repo>/multiplayer/wrangler.toml    Worker config and Durable Object migration
<repo>/stk-assets/                  raw karts, tracks, music, sfx, textures
<repo>/cmake_build/                 native build output
wasm/build/, wasm/prefix/           dependency sources and installed libraries
~/emsdk/                            Emscripten SDK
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
