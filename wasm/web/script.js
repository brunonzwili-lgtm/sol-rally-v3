import pako from "https://cdn.jsdelivr.net/npm/pako@2.1.0/+esm";
import * as mp from "./multiplayer.js?v=113";

let db = null;
let db_name = "stk_db_v4";
let store_name = "stk_store";
let idbfs_mount = null;
// Bump whenever the packed assets change: the browser caches the unpacked
// tarball in IndexedDB under this version, so without a bump a stale copy
// keeps being reused and asset edits never appear.
let data_version = 153;

// Local preview helper: /?track=abyss launches straight into that track.
// Without the query parameter the game starts normally.
function launchArgsFromURL() {
  const track = new URLSearchParams(location.search).get("track");
  if (!track) return [];
  return ["-N", "-R", "--track=" + track];
}

let start_button = document.getElementById("start_button");
let status_text = document.getElementById("status_text");
let info_container = document.getElementById("info_container");
let landing_stack = document.getElementById("landing_stack");
let bg_video = document.getElementById("bg_video");
let quality_select = document.getElementById("quality_select");
let reset_button = document.getElementById("reset_button");

let syncing_fs = false;
let config = {};

function load_db() {
  if (db) return db;
  return new Promise((resolve, reject) => {
    let request = indexedDB.open(db_name, 1);
    request.onerror = (event) => {
      reject(event);
    };
    request.onsuccess = (event) => {
      db = event.target.result;
      resolve(db);
    };
    request.onupgradeneeded = (event) => {
      let db = event.target.result;
      db.createObjectStore(store_name);
    };
  });
}

function request_async(request) {
  return new Promise((resolve, reject) => {
    request.onerror = (event) => {
      reject(event);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
  });
}

async function delete_db() {
  // Do NOT use indexedDB.deleteDatabase() here: it never resolves while any
  // other tab holds a connection to the same database, which left the page
  // stuck on "Loading game files..." forever. Clearing the object store
  // works with a normal transaction and cannot be blocked that way.
  let store = await load_store();
  await new Promise((resolve, reject) => {
    let request = store.clear();
    request.onerror = (event) => reject(event);
    request.onsuccess = () => resolve();
  });
}

async function load_store() {
  await load_db();
  let transaction = db.transaction(store_name, "readwrite");
  let store = transaction.objectStore(store_name);
  return store;
}

async function check_db(key) {
  let store = await load_store();
  return await request_async(store.count(key));
}

async function read_db(key) {
  let store = await load_store();
  return await request_async(store.get(key));
}

async function write_db(key, data) {
  let store = await load_store();
  return await request_async(store.put(data, key));
}

async function read_db_chunks(key) {
  let {size, chunk_count} = await read_db(key);
  let offset = 0;
  let array = new Uint8Array(size);
  
  for (let i = 0; i < chunk_count; i++) {
    let chunk_array = await read_db(key + "." + i);
    array.set(chunk_array, offset);
    offset += chunk_array.length;
  }

  return array;
}

async function write_db_chunks(key, data) {
  let size = data.length;
  let chunk_size = 20_000_000;
  let chunk_count = Math.ceil(size / chunk_size);

  let offset = 0;
  for (let i = 0; i < chunk_count; i++) {
    let chunk_array = data.slice(offset, offset + chunk_size);
    await write_db(key + "." + i, chunk_array);
    offset += chunk_size;
  }

  await write_db(key, {size, chunk_count});
}

async function download_chunks(url) {
  let path = url.split("/");
  let filename = path.pop();
  let base_url = path.join("/");

  status_text.textContent = `Downloading manifest for ${filename}...`;
  // Cache-bust the manifest: a CDN-cached copy from a previous pack would
  // declare the wrong byte count and fail the download.
  let r1 = await fetch(url + ".manifest?t=" + Date.now(), { cache: "no-store" });
  let manifest = (await r1.text()).split("\n");
  let size = parseInt(manifest.shift());
  manifest.pop();

  let offset = 0;
  let chunk = null;
  let array = new Uint8Array(size);
  let chunk_count = manifest.length;
  let current_chunk = 1;

  while (chunk = manifest.shift()) {
    let mb_progress = Math.floor(offset / (1024 ** 2))
    let mb_total = Math.floor(size / (1024 ** 2))
    status_text.textContent = `Downloading ${filename}... (chunk ${current_chunk}/${chunk_count}, ${mb_progress}/${mb_total}MiB)`;

    // Version chunk URLs so a new pack never collides with cached chunks
    // from a previous pack (same filenames, different bytes).
    let r2 = await fetch(base_url + "/" + chunk + "?v=" + data_version);
    if (!r2.ok)
      throw new Error(`Failed to download ${chunk}: HTTP ${r2.status}`);
    let buffer = await r2.arrayBuffer();
    let chunk_array = new Uint8Array(buffer);
    if (offset + chunk_array.length > size)
      throw new Error(`${chunk} overruns the size declared in the manifest`);
    array.set(chunk_array, offset);
    offset += chunk_array.length;  
    current_chunk++;
  }

  if (offset !== size)
    throw new Error(`Incomplete download: got ${offset} of ${size} bytes`);

  return array.buffer;
}

async function extract_tar(url, fs_path, use_cache = false) {
  //download tar file from server and decompress
  let decompressed;
  let filename = url.split("/").pop();
  console.log("extract_tar: start", filename);
  if (!use_cache || !await check_db(url)) {
    let compressed = await download_chunks(url);
    status_text.textContent = `Decompressing ${filename}...`;
    decompressed = pako.inflate(compressed);
    compressed = null;
    if (use_cache) {
      status_text.textContent = `Saving ${filename} to the cache...`;
      await write_db_chunks(url, decompressed);
    }
  }
  else {
    decompressed = await read_db_chunks(url);
  }
  console.log("extract_tar: decompressed, size =", decompressed.length);

  //read the tar file and add to emscripten's fs
  status_text.textContent = `Extracting ${filename}...`;
  let files = untar(decompressed);
  decompressed = null;
  let dirs = 0, written = 0;
  for (let file of files) {
    let relative_path = file.name.substring(1);
    let out_path = fs_path + relative_path;
    if (file.type === "5" || out_path.endsWith("/")) {
      dirs++;
      try {
        FS.mkdir(out_path);
      }
      catch {}
    }
    else {
      FS.writeFile(out_path, new Uint8Array(file.buffer));
      written++;
    }
    if (written % 2000 === 0 && written > 0)
      status_text.textContent = `Extracting files... (${written} done)`;
  }
  status_text.textContent = `Extracted ${written} files and ${dirs} directories`;
  console.log("extract_tar: done, files =", written, "dirs =", dirs);
}

function untar(data) {
  // Minimal tar reader for the ustar/pax archives produced by pack_assets.sh.
  // js-untar was unusably slow on these archives and choked on pax headers.
  let view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let base = data.byteOffset;

  function read_str(pos, len) {
    let end = pos;
    let limit = pos + len;
    while (end < limit && view.getUint8(end) !== 0) end++;
    return String.fromCharCode.apply(null, new Uint8Array(data.buffer, base + pos, end - pos));
  }

  function read_octal(pos, len) {
    let s = read_str(pos, len).replace(/\0/g, "").trim();
    if (!s) return 0;
    let v = parseInt(s, 8);
    return Number.isNaN(v) ? 0 : v;
  }

  let files = [];
  let pos = 0;
  let pax_path = null;
  let global_path = null;

  while (pos + 512 <= data.byteLength) {
    if (view.getUint32(pos, true) === 0) break;  // end-of-archive marker

    let name = read_str(pos, 100);
    let size = read_octal(pos + 124, 12);
    let type = read_str(pos + 156, 1) || "0";
    let prefix = read_str(pos + 345, 155);

    if (type === "x" || type === "g") {
      // extended header: records are "<len> <key>=<value>\n"
      let p = pos + 512;
      let end = pos + 512 + size;
      let rec_path = null;
      while (p + 1 < end) {
        let sp = p;
        while (sp < end && view.getUint8(sp) !== 32) sp++;
        let rec_len = parseInt(read_str(p, sp - p), 10);
        if (!rec_len || Number.isNaN(rec_len)) break;
        let kv = read_str(sp + 1, p + rec_len - (sp + 1)).replace(/\n$/, "");
        let eq = kv.indexOf("=");
        if (eq > 0 && kv.slice(0, eq) === "path") rec_path = kv.slice(eq + 1);
        p += rec_len;
      }
      if (type === "x") pax_path = rec_path;
      else global_path = rec_path;
    }
    else {
      let full = pax_path || global_path || (prefix ? prefix + "/" + name : name);
      files.push({
        name: full,
        type: type,
        buffer: type === "0" ? data.buffer.slice(base + pos + 512, base + pos + 512 + size) : new ArrayBuffer(0)
      });
    }

    pos += 512 + Math.ceil(size / 512) * 512;
  }

  return files;
}

async function load_data() {
  //check if we need to update the assets bundle
  if (!await check_db("/version") || !(await read_db("/version") == data_version)) {
    await delete_db();
    await write_db("/version", data_version);
  }

  let quality = quality_select.value;
  let data_url = `game/data_${quality}.tar.gz`;
  console.log("load_data: quality =", quality, "url =", data_url);
  await extract_tar(data_url, "/data", true);
  await apply_dev_assets(quality);
  console.log("load_data: extraction complete");
}

// Local-only fast preview: overwrite individual loose assets from
// game/dev_assets.json after the cached tar is unpacked. This avoids
// repacking and re-downloading a 120MB texture pack for every GUI tweak.
// It is inert on the deployed site unless ?devpatch=1 is present.
async function apply_dev_assets(quality) {
  const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const forced = new URLSearchParams(location.search).has("devpatch");
  if (!local && !forced) return;

  let entries;
  try {
    const res = await fetch(`game/dev_assets.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    entries = await res.json();
  } catch (e) {
    console.warn("dev assets: manifest unavailable", e);
    return;
  }

  for (const [virtual_path, relative_path] of Object.entries(entries)) {
    try {
      const url = `game/data_${quality}/${relative_path}?t=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        console.warn("dev assets: failed", url, res.status);
        continue;
      }
      const parts = virtual_path.split("/");
      parts.pop();
      let dir = "/data";
      for (const part of parts) {
        dir += "/" + part;
        try { FS.mkdir(dir); } catch {}
      }
      FS.writeFile("/data/" + virtual_path, new Uint8Array(await res.arrayBuffer()));
      console.info("dev assets: applied", virtual_path);
    } catch (e) {
      console.warn("dev assets: failed", virtual_path, e);
    }
  }
}

async function load_idbfs() {
  idbfs_mount = FS.mount(IDBFS, {}, "/home").mount;
  await sync_idbfs(true);
}

function sync_idbfs(populate = false) {
  if (syncing_fs) return;
  syncing_fs = true;
  return new Promise((resolve, reject) => {
    idbfs_mount.type.syncfs(idbfs_mount, populate, (err) => {
      syncing_fs = false;
      if (err) reject(err);
      else resolve();
    });
  })
}

function wait_for_frame() {
  // A backgrounded tab may never fire requestAnimationFrame. That would stall
  // a race started by a room event while the player is on another tab, so
  // fall back to a short timer.
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    requestAnimationFrame(finish);
    setTimeout(finish, 250);
  });
}

function set_websocket_url(url) {
  if (typeof Module.websocket === "undefined") 
    Module.websocket = {};
  if (typeof SOCKFS.websocketArgs !== "undefined") 
    SOCKFS.websocketArgs.url = url;
  Module.websocket.url = url;
}

async function load_config() {
  let response = await fetch("config.json");
  config = await response.json();
  globalThis.config = config;
}

// ---- Cosmetic kart entitlements -------------------------------------------
// The C++ kart screens poll these globals. Nothing is unlocked until the
// read-only Solana check has produced an entitlement for the signed-in wallet.
let kartAccessState = {
  version: 0,
  ready: false,
  status: "Kart unlocks not loaded",
  blob: "",
  map: {}
};
let kartAccessPending = null;

function publishKartAccess(map, status, ready) {
  const nextMap = map || {};
  const nextStatus = String(status || "");
  const nextReady = !!ready;
  const blob = Object.keys(nextMap)
    .map((ident) => ident + ":" + (nextMap[ident] ? "1" : "0"))
    .join("|");
  // C++ polls every frame. Avoid a version bump when nothing changed, or the
  // kart ribbon would rebuild itself continuously while the player is signed
  // out.
  if (blob === kartAccessState.blob && nextStatus === kartAccessState.status &&
      nextReady === kartAccessState.ready) return;

  kartAccessState.map = nextMap;
  kartAccessState.status = nextStatus;
  kartAccessState.ready = nextReady;
  kartAccessState.blob = blob;
  // C++ consumes a version change by rebuilding the whole kart ribbon. Once
  // the game is running that rebuild can land in the middle of a click/key
  // event and leaves stale DynamicRibbonWidget rows behind. Publish fresh
  // values for JS callers, but do not ask C++ to rebuild after boot; the
  // entitlement map was already populated on the first poll.
  if (!globalThis.__solrallyGameStarted)
    globalThis.__solrallyKartAccessVersion = ++kartAccessState.version;
  globalThis.__solrallyKartAccessBlob = blob;
  globalThis.__solrallyKartAccessStatus = kartAccessState.status;
  globalThis.__solrallyKartAccessReady = kartAccessState.ready ? 1 : 0;
}

function kartAccessAllows(ident) {
  return !!(ident && kartAccessState.map[String(ident)]);
}

function refreshKartAccess() {
  if (kartAccessPending) return kartAccessPending;
  kartAccessPending = (async () => {
    const privy = globalThis.__solrallyPrivy;
    const signedIn = privy && typeof privy.isSignedIn === "function" &&
      privy.isSignedIn();
    // Seeker is an alternate wallet source for the same devnet kart PDAs.
    const seeker = globalThis.__solrallySeeker;
    const seekerAddress = seeker && typeof seeker.address === "function"
      ? String(seeker.address() || "") : "";
    const address = signedIn && typeof privy.walletAddress === "function"
      ? String(privy.walletAddress() || "") : seekerAddress;
    try {
      const store = await import("/kart-store.js?v=5");
      // Includes the free karts even when signed out, so every kart keeps its
      // real name and only Kiki/Rabbi/Phantom show a lock badge.
      const map = await store.entitlementsForOwner(address);
      publishKartAccess(map,
        address ? "Kart unlocks loaded" : "Free karts ready; sign in for paid karts",
        true);
      return !!address;
    } catch (e) {
      publishKartAccess({}, "Kart unlocks unavailable: " + (e && e.message || e), false);
      return false;
    }
  })().then((value) => { kartAccessPending = null; return value; },
            (error) => { kartAccessPending = null; throw error; });
  return kartAccessPending;
}

globalThis.__solrallyKartAccessVersion = 0;
globalThis.__solrallyKartAccessBlob = "";
globalThis.__solrallyKartAccessStatus = kartAccessState.status;
globalThis.__solrallyKartAccessReady = 0;
globalThis.__solrallyKartAccess = {
  refresh: refreshKartAccess,
  allows: kartAccessAllows,
  status: () => kartAccessState.status
};

window.addEventListener("storage", (event) => {
  if (!event.key || event.key === "solrally-kart-event" ||
      event.key.indexOf("privy") === 0 || event.key.indexOf("solrally") === 0)
    refreshKartAccess().catch(() => {});
});
window.addEventListener("message", (event) => {
  const data = event.data;
  if (data && (data.type === "solrally-karts-changed" ||
               data.type === "solrally-signed-in"))
    refreshKartAccess().catch(() => {});
});
window.addEventListener("solrally-seeker-connected", () => {
  refreshKartAccess().catch(() => {});
});
try {
  const kartChannel = new BroadcastChannel("solrally-karts");
  kartChannel.onmessage = () => refreshKartAccess().catch(() => {});
  const authChannel = new BroadcastChannel("solrally-auth");
  authChannel.onmessage = () => refreshKartAccess().catch(() => {});
} catch (_) {}

async function main() {
  globalThis.ready = true;
  await load_config();
  refreshKartAccess().catch(() => {});
  await load_idbfs();
  if (config.ws_enabled) {
    set_websocket_url(config.ws_proxy);
  }
  // The room client stays configured even though the UI now lives inside the
  // game: the STK GUI screen calls it through the C++ bridge.
  if (config.multiplayer_url) mp.configureMultiplayer(config.multiplayer_url);

  start_button.onclick = start_game;
  if (reset_button) reset_button.onclick = reset_cache;
  start_button.disabled = false;
  status_text.innerText = "";
}

// Escape hatch for a stuck loader: clear the cached data pack and reload.
async function reset_cache() {
  status_text.textContent = "Clearing cached game files...";
  if (reset_button) reset_button.style.display = "none";
  try {
    await delete_db();
  } catch (e) {
    console.warn("reset_cache: clear failed", e);
  }
  location.reload();
}

function watch_load() {
  // If the loader is still on its first message, something is hanging before
  // the download even starts (usually a stale/blocked IndexedDB cache).
  let watchdog = setTimeout(() => {
    if (status_text.textContent === "Loading game files...") {
      status_text.textContent =
        "Loading game files... taking too long? Close other tabs with this site open, then reset the cache.";
      if (reset_button) reset_button.style.display = "inline-block";
    }
  }, 12000);
  return watchdog;
}

async function start_game() {
  status_text.textContent = "Loading game files...";
  start_button.disabled = true;
  if (reset_button) reset_button.style.display = "none";
  let watchdog = watch_load();
  try {
    await load_data();
  }
  catch (e) {
    clearTimeout(watchdog);
    status_text.textContent = `Failed to load game files: ${e.message || e}`;
    start_button.disabled = false;
    if (reset_button) reset_button.style.display = "inline-block";
    throw e;
  }
  clearTimeout(watchdog);
  if (reset_button) reset_button.style.display = "none";
  await wait_for_frame();
  status_text.textContent = "Launching game...";

  await wait_for_frame();
  // Surface async runtime failures on the page: run() succeeding does not
  // mean the game survived init (abort/exception happens a frame later and
  // would otherwise leave a bare black canvas with no message).
  install_runtime_error_hooks();
  try {
    const canvas = document.getElementById("canvas");
    console.log("Canvas CSS size:", canvas.clientWidth, "x", canvas.clientHeight);
    console.log("Canvas drawing buffer:", canvas.width, "x", canvas.height);
    callMain(launchArgsFromURL());
    postRun();
    globalThis.__solrallyGameStarted = true;
    // A restored Privy session can leave the account iframe overlay open from
    // a previous tab. Close it on launch so the actual game menu is playable.
    if (typeof globalThis.__solrallyHideAccountOverlay === "function")
      globalThis.__solrallyHideAccountOverlay();
    // The C++ GUI receives keyboard input through the canvas. Without an
    // explicit focus the landing page leaves BODY active and menu/arrow keys
    // appear dead to the player.
    canvas.setAttribute("tabindex", "0");
    const refocus_canvas = () => {
      const overlay = document.getElementById("account_overlay");
      if (overlay && overlay.classList.contains("open")) return;
      canvas.focus({ preventScroll: true });
    };
    refocus_canvas();
    let refocus_attempts = 0;
    const refocus_interval = setInterval(() => {
      if (++refocus_attempts > 50 || !globalThis.__solrallyGameStarted)
      {
        clearInterval(refocus_interval);
        return;
      }
      if (document.activeElement !== canvas) refocus_canvas();
    }, 100);
    // A first-time Privy session can already be parked before the game boots
    // (or the inline auth module can finish loading after this module). Keep
    // checking briefly so the required nickname card is never skipped.
    (function waitForNicknameGate(attempt) {
      if (typeof globalThis.__solrallyMaybeShowNicknameGate === 'function')
        globalThis.__solrallyMaybeShowNicknameGate();
      else if (attempt < 80)
        setTimeout(function () { waitForNicknameGate(attempt + 1); }, 100);
    })(0);
  } catch (e) {
    console.error("run() failed:", e);
    show_fatal(`Game launch failed: ${e.message || e}`);
    start_button.disabled = false;
    throw e;
  }
  info_container.style.zIndex = 0;
  info_container.style.display = "none";
  if (landing_stack) { landing_stack.style.zIndex = 0; landing_stack.style.display = "none"; }
  if (bg_video) { bg_video.pause(); bg_video.style.display = "none"; }
  globalThis.set_touch_controls(true);
  sync_idbfs();

  console.warn("Warning: Opening devtools may harm the game's performance.");
}

let runtime_hooks_installed = false;
function install_runtime_error_hooks() {
  if (runtime_hooks_installed) return;
  runtime_hooks_installed = true;
  const orig_printErr = Module.printErr;
  Module.printErr = function (text) {
    if (orig_printErr) orig_printErr(text);
    else if (console.warn) console.warn(text);
    record_runtime_log(String(text));
  };
  Module.onAbort = function (msg) {
    console.error("Game aborted:", msg);
    show_fatal(`Game aborted: ${msg || "see console (Info level) for details"}\n${recent_runtime_log()}`);
    start_button.disabled = false;
  };
  window.addEventListener("error", (e) => {
    if (!e.filename || e.filename.includes("solrally") || e.filename.includes("script.js")) {
      console.error("window.onerror:", e.message);
      record_runtime_log("window.onerror: " + e.message);
    }
  });
}

let runtime_log_lines = [];
function record_runtime_log(text) {
  runtime_log_lines.push(text);
  if (runtime_log_lines.length > 20) runtime_log_lines.shift();
}
function recent_runtime_log() {
  return runtime_log_lines.slice(-10).join("\n");
}
function show_fatal(msg) {
  status_text.textContent = msg;
  // Re-show the overlay so the message is visible instead of a black canvas.
  info_container.style.display = "";
  info_container.style.zIndex = 2;
  if (landing_stack) { landing_stack.style.display = ""; landing_stack.style.zIndex = 2; }
  if (bg_video) { bg_video.style.display = ""; bg_video.play().catch(() => {}); }
  globalThis.set_touch_controls(false);
  start_button.disabled = false;
}

Module["canvas"] = document.getElementById("canvas")
// Clicking the game should always return keyboard focus to it.
Module["canvas"].addEventListener("pointerdown", () =>
  Module["canvas"].focus({ preventScroll: true }));

// Bust stale caches on the wasm binary.
// An old cached solrally.wasm paired with the current solrally.js
// aborts with "No EM_ASM constant found at address ...". Versioning the URL
// guarantees a matching pair no matter what any CDN or browser cached.
Module["locateFile"] = (path) =>
  path.endsWith(".wasm") ? path + "?v=" + data_version : path;
globalThis.main = main;
globalThis.sync_idbfs = sync_idbfs;
globalThis.load_idbfs = load_idbfs;

let poll_runtime_interval = setInterval(() => {
  if (globalThis.ready) {
    main();
    clearInterval(poll_runtime_interval);
  }
}, 100);

// Neon submit feedback stays visible after the landing page is hidden, so a
// finished race always reports whether its lap was actually recorded.
(function install_submit_toast() {
  const toast = document.createElement("div");
  toast.id = "submit_toast";
  toast.setAttribute("role", "status");
  Object.assign(toast.style, {
    position: "fixed",
    left: "50%",
    bottom: "24px",
    transform: "translateX(-50%)",
    maxWidth: "90vw",
    padding: "10px 18px",
    borderRadius: "999px",
    background: "rgba(8, 12, 20, 0.9)",
    border: "1px solid rgba(255, 255, 255, 0.35)",
    color: "#ffffff",
    font: "600 14px/1.3 system-ui, sans-serif",
    textAlign: "center",
    pointerEvents: "none",
    zIndex: "9999",
    display: "none",
  });
  document.body.appendChild(toast);

  // The compiled game prints "Recorded on Neon" for both real Neon writes and
  // local fallbacks. Correct it here from the transaction prefix so the toast
  // is always honest, even before the C++ fix ships.
  function sanitizeStatus(s) {
    if (/^Recorded on Neon/i.test(s) && /Tx\s+local-/i.test(s)) {
      return s.replace(/^Recorded on Neon/i, "Neon unavailable - lap queued for retry");
    }
    return s;
  }
  let last_msg = "";
  let hide_at = 0;
  setInterval(() => {
    const msg = sanitizeStatus(String(globalThis.__solrallyStatus || ""));
    const now = Date.now();
    if (msg && msg !== last_msg) {
      last_msg = msg;
      toast.textContent = msg;
      toast.style.display = "block";
      hide_at = now + 7000;
    } else if (hide_at && now > hide_at) {
      toast.style.display = "none";
      hide_at = 0;
    }
  }, 400);
})();

// ---------------------------------------------------------------------------
// Touch controls. The WASM game only reads keyboard events, so each on-screen
// button synthesises the matching key press/release. Arrow keys drive steering
// and acceleration; the action buttons mirror the game's default key binds.
// ---------------------------------------------------------------------------
(function install_touch_controls() {
  const specs = {
    ArrowUp:    { key: "ArrowUp",    code: "ArrowUp",    keyCode: 38 },
    ArrowDown:  { key: "ArrowDown",  code: "ArrowDown",  keyCode: 40 },
    ArrowLeft:  { key: "ArrowLeft",  code: "ArrowLeft",  keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    Space:      { key: " ",          code: "Space",      keyCode: 32 },
    Enter:      { key: "Enter",      code: "Enter",      keyCode: 13 },
    Escape:     { key: "Escape",     code: "Escape",     keyCode: 27 },
    Backspace:  { key: "Backspace",  code: "Backspace",  keyCode: 8  },
    KeyN:       { key: "n",          code: "KeyN",       keyCode: 78 },
    KeyV:       { key: "v",          code: "KeyV",       keyCode: 86 },
  };

  const overlay = document.getElementById("touch_controls");
  const canvas = document.getElementById("canvas");
  const pointer_keys = new Map();   // pointerId -> button element
  const key_holders = new Map();    // key name -> number of fingers holding it
  const held_buttons = new Map();   // key name -> button element

  // ?touch=1 forces the overlay on (useful for testing on a desktop).
  const query = new URLSearchParams(location.search);
  const touch_capable = query.has("touch") ||
    (navigator.maxTouchPoints || 0) > 0 ||
    (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  let game_running = false;

  function dispatch_key(name, down) {
    const spec = specs[name];
    if (!spec) return;
    const event = new KeyboardEvent(down ? "keydown" : "keyup", {
      key: spec.key,
      code: spec.code,
      bubbles: false,
      cancelable: true,
      repeat: false,
    });
    // Synthetic KeyboardEvents ignore keyCode/which in most browsers, but
    // Emscripten's SDL bridge reads them, so define them explicitly.
    Object.defineProperties(event, {
      keyCode:  { get: () => spec.keyCode },
      which:    { get: () => spec.keyCode },
      charCode: { get: () => (down && spec.keyCode === 32 ? 32 : 0) },
    });
    // Emscripten normally binds keydown to window; dispatch to the other
    // plausible targets too so a different SDL build still receives it.
    [window, document, canvas].forEach((target) => {
      if (target) target.dispatchEvent(event);
    });
  }

  function release_pointer(pointer_id) {
    const button = pointer_keys.get(pointer_id);
    if (!button) return;
    pointer_keys.delete(pointer_id);
    const name = button.dataset.key;
    const holders = (key_holders.get(name) || 1) - 1;
    if (holders > 0) {
      key_holders.set(name, holders);
      return;
    }
    key_holders.delete(name);
    held_buttons.delete(name);
    button.classList.remove("down");
    dispatch_key(name, false);
  }

  function release_all() {
    Array.from(pointer_keys.keys()).forEach(release_pointer);
  }

  if (overlay) {
    overlay.querySelectorAll(".touch_btn").forEach((button) => {
      const name = button.dataset.key;
      if (!specs[name]) return;
      held_buttons.set(name, button);

      button.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        if (pointer_keys.has(event.pointerId)) return;
        pointer_keys.set(event.pointerId, button);
        const holders = (key_holders.get(name) || 0) + 1;
        key_holders.set(name, holders);
        button.classList.add("down");
        if (holders === 1) dispatch_key(name, true);
        try { button.setPointerCapture(event.pointerId); } catch (e) {}
      });
      ["pointerup", "pointercancel", "lostpointercapture"].forEach((type) => {
        button.addEventListener(type, (event) => release_pointer(event.pointerId));
      });
      button.addEventListener("contextmenu", (event) => event.preventDefault());
      button.addEventListener("dragstart", (event) => event.preventDefault());
    });
  }

  window.addEventListener("blur", release_all);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) release_all();
  });

  globalThis.set_touch_controls = function (running) {
    game_running = !!running;
    if (!overlay) return;
    const show = game_running && touch_capable;
    overlay.classList.toggle("enabled", show);
    overlay.setAttribute("aria-hidden", show ? "false" : "true");
    if (!show) release_all();
  };

  globalThis.set_touch_controls(false);
})();