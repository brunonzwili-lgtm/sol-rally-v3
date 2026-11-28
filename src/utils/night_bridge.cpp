//
//  SuperTuxKart - a fun racing game with go-kart
//  Copyright (C) 2004-2015  Steve Baker <sjbaker1@airmail.net>,
//  Copyright (C) 2004-2015  SuperTuxKart-Team
//
//  This program is free software; you can redistribute it and/or
//  modify it under the terms of the GNU General Public License
//  as published by the Free Software Foundation; either version 3
//  of the License, or (at your option) any later version.
//
//  This program is distributed in the hope that it will be useful,
//  but WITHOUT ANY WARRANTY; without even the implied warranty of
//  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
//  GNU General Public License for more details.
//
//  You should have received a copy of the GNU General Public License
//  along with this program; if not, write to the Free Software
//  Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307, USA.
//

#include "utils/night_bridge.hpp"

#include "config/player_manager.hpp"
#include "utils/account_store.hpp"
#include "utils/string_utils.hpp"

#include <map>
#include <sstream>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

// Static so the buffers outlive the EM_ASM call; Emscripten has no closure
// capture to hang a std::string off. JS writes UTF-8 into these through
// HEAPU8, and we read them back as NUL-terminated C strings.
static char s_line_buf[32768] = {0};
static char s_status_buf[2048] = {0};
static char s_nick_buf[1024] = {0};
static char s_addr_buf[1024] = {0};
static char s_kart_access_buf[4096] = {0};
static char s_kart_status_buf[1024] = {0};
static std::map<std::string, bool> s_kart_access;
static std::string s_kart_access_status;
static int s_kart_access_version = -1;

// The race waiting to be submitted. Held here rather than in JS because it is
// produced by the race and consumed by a screen the player may not open for
// several minutes; a module reload must not lose it.
static std::string s_race_track;
static std::string s_race_track_id;
static std::string s_race_kart;
static std::string s_race_player;
static float        s_race_lap_ms = 0.0f;
static bool         s_race_valid  = false;

// ---------------------------------------------------------------------------
void NightBridge::ensureModule()
{
#ifdef __EMSCRIPTEN__
    // The bundle is a module, so it lands on globalThis asynchronously. The
    // loading flag keeps this from firing a fresh import() every frame.
    EM_ASM({
        if (!globalThis.solrallyArkiv && !globalThis.__solrallyArkivLoading) {
            globalThis.__solrallyArkivLoading = true;
            // Neon DB (db.js) is expected to be loaded by the page already;
            // pull it in dynamically as a fallback so the bridge never blocks.
            const s = document.createElement('script');
            s.src = '/db.js';
            s.onload = function () { globalThis.__solrallyArkivLoading = false; };
            s.onerror = function (e) {
                globalThis.__solrallyArkivLoading = false;
                globalThis.__solrallyArkivError = String(e);
            };
            document.head.appendChild(s);
        }
    });
#endif
}   // ensureModule

// ---------------------------------------------------------------------------
bool NightBridge::moduleReady()
{
#ifdef __EMSCRIPTEN__
    return (bool)EM_ASM_INT({ return globalThis.solrallyArkiv ? 1 : 0; });
#else
    return false;
#endif
}   // moduleReady

// ---------------------------------------------------------------------------
std::string NightBridge::moduleError()
{
#ifdef __EMSCRIPTEN__
    static char s_err_buf[512] = {0};
    EM_ASM({
        const buf = $0;
        const msg = globalThis.__solrallyArkivError || '';
        const enc = new TextEncoder();
        for (let i = 0; i < 512; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(msg), buf);
    }, (int)s_err_buf);
    return std::string(s_err_buf);
#else
    return std::string();
#endif
}   // moduleError

// ---------------------------------------------------------------------------
void NightBridge::connectWallet()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyArkiv;
        if (!api) {
            // Callers are expected to wait for moduleReady(); if one does not,
            // a status line beats an undefined-property trap.
            globalThis.__solrallyStatus = globalThis.__solrallyArkivError
                ? 'Neon DB module failed to load'
                : 'Neon DB module still loading';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        api.connectWallet().then(function (r) {
            const addr = (typeof r === 'string') ? r
                       : (r && r.address) ? String(r.address) : '';
            globalThis.__solrallyWallet = addr;
            globalThis.__solrallyStatus = addr ? 'Wallet connected: ' + addr
                                               : 'Wallet connected';
            globalThis.__solrallyStatusReady = 1;
        }).catch(function (e) {
            globalThis.__solrallyStatus = 'Wallet error: ' + String(e).slice(0, 120);
            globalThis.__solrallyStatusReady = 1;
        });
    });
#endif
}   // connectWallet

// ---------------------------------------------------------------------------
void NightBridge::showPlayerAccountOverlay()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        if (globalThis.__solrallyShowAccountOverlay)
            globalThis.__solrallyShowAccountOverlay();
    });
#endif
}   // showPlayerAccountOverlay

// ---------------------------------------------------------------------------
void NightBridge::hidePlayerAccountOverlay()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        if (globalThis.__solrallyHideAccountOverlay)
            globalThis.__solrallyHideAccountOverlay();
    });
#endif
}   // hidePlayerAccountOverlay

// ---------------------------------------------------------------------------
void NightBridge::showKartMarketOverlay()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        if (globalThis.__solrallyShowKartMarket)
            globalThis.__solrallyShowKartMarket();
    });
#endif
}   // showKartMarketOverlay

// ---------------------------------------------------------------------------
void NightBridge::hideKartMarketOverlay()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        if (globalThis.__solrallyHideKartMarket)
            globalThis.__solrallyHideKartMarket();
    });
#endif
}   // hideKartMarketOverlay

// ---------------------------------------------------------------------------
// Privy calls all go through one tiny global installed by privy-auth.js. The
// bridge only decodes the C strings, forwards the call, and lets the JS side
// publish a status line that pollStatus() will pick up.
// ---------------------------------------------------------------------------
void NightBridge::privySignIn(const std::string &provider)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const p = globalThis.__solrallyPrivy;
        if (!p || !p.ready)
        {
            globalThis.__solrallyStatus = 'Sign-in is not configured';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        p.startOAuth(UTF8ToString($0)).catch(function (e) {
            globalThis.__solrallyStatus = 'Sign-in error: ' +
                String(e && e.message ? e.message : e).slice(0, 120);
            globalThis.__solrallyStatusReady = 1;
        });
    }, provider.c_str());
#endif
}   // privySignIn

// ---------------------------------------------------------------------------
void NightBridge::privySendCode(const std::string &type,
                                const std::string &value)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const p = globalThis.__solrallyPrivy;
        if (!p || !p.ready)
        {
            globalThis.__solrallyStatus = 'Sign-in is not configured';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        p.sendCode(UTF8ToString($0), UTF8ToString($1)).catch(function (e) {
            globalThis.__solrallyStatus = 'Code error: ' +
                String(e && e.message ? e.message : e).slice(0, 120);
            globalThis.__solrallyStatusReady = 1;
        });
    }, type.c_str(), value.c_str());
#endif
}   // privySendCode

// ---------------------------------------------------------------------------
void NightBridge::privyVerifyCode(const std::string &type,
                                  const std::string &value,
                                  const std::string &code)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const p = globalThis.__solrallyPrivy;
        if (!p || !p.ready)
        {
            globalThis.__solrallyStatus = 'Sign-in is not configured';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        p.verifyCode(UTF8ToString($0), UTF8ToString($1), UTF8ToString($2))
         .catch(function (e) {
            globalThis.__solrallyStatus = 'Sign-in error: ' +
                String(e && e.message ? e.message : e).slice(0, 120);
            globalThis.__solrallyStatusReady = 1;
        });
    }, type.c_str(), value.c_str(), code.c_str());
#endif
}   // privyVerifyCode

// ---------------------------------------------------------------------------
void NightBridge::privyCreateWallets()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const p = globalThis.__solrallyPrivy;
        if (!p || !p.ready)
        {
            globalThis.__solrallyStatus = 'Sign-in is not configured';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        p.createWallets().catch(function (e) {
            globalThis.__solrallyStatus = 'Wallet error: ' +
                String(e && e.message ? e.message : e).slice(0, 120);
            globalThis.__solrallyStatusReady = 1;
        });
    });
#endif
}   // privyCreateWallets

// ---------------------------------------------------------------------------
bool NightBridge::consumePrivySignIn()
{
#ifdef __EMSCRIPTEN__
    return (bool)EM_ASM_INT({
        const done = !!globalThis.__solrallyPrivySignedIn;
        globalThis.__solrallyPrivySignedIn = 0;
        return done ? 1 : 0;
    });
#else
    return false;
#endif
}   // consumePrivySignIn

// ---------------------------------------------------------------------------
std::string NightBridge::privyWalletAddress()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const buf = $0;
        const addr = String(globalThis.__solrallyWallet || '');
        const enc = new TextEncoder();
        for (let i = 0; i < 1024; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(addr), buf);
    }, (int)s_addr_buf);
    return std::string(s_addr_buf);
#else
    return std::string();
#endif
}   // privyWalletAddress

// ---------------------------------------------------------------------------
void NightBridge::refreshKartAccess()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.__solrallyKartAccess;
        if (api && typeof api.refresh === 'function')
            api.refresh().catch(function () {});
    });
#endif
}   // refreshKartAccess

// ---------------------------------------------------------------------------
bool NightBridge::pollKartAccess(std::string &out)
{
#ifdef __EMSCRIPTEN__
    const int version = EM_ASM_INT({ return globalThis.__solrallyKartAccessVersion || 0; });
    if (version == s_kart_access_version) return false;
    s_kart_access_version = version;

    EM_ASM({
        const buf = $0;
        const txt = globalThis.__solrallyKartAccessBlob || '';
        const enc = new TextEncoder();
        for (let i = 0; i < 4096; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(txt), buf);
    }, (int)s_kart_access_buf);

    EM_ASM({
        const buf = $0;
        const txt = globalThis.__solrallyKartAccessStatus || '';
        const enc = new TextEncoder();
        for (let i = 0; i < 1024; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(txt), buf);
    }, (int)s_kart_status_buf);

    out = std::string(s_kart_access_buf);
    s_kart_access_status = std::string(s_kart_status_buf);
    s_kart_access.clear();

    std::istringstream rows(out);
    std::string row;
    while (std::getline(rows, row, '|'))
    {
        const size_t split = row.rfind(':');
        if (split == std::string::npos || split == 0 ||
            split + 1 >= row.size()) continue;
        const std::string ident = row.substr(0, split);
        s_kart_access[ident] = row.substr(split + 1) == "1";
    }
    return true;
#else
    (void)out;
    return false;
#endif
}   // pollKartAccess

// ---------------------------------------------------------------------------
bool NightBridge::isKartUnlocked(const std::string &ident)
{
    if (ident.empty()) return false;
    std::map<std::string, bool>::const_iterator it = s_kart_access.find(ident);
    return it != s_kart_access.end() && it->second;
}   // isKartUnlocked

// ---------------------------------------------------------------------------
std::string NightBridge::kartAccessStatus()
{
    return s_kart_access_status;
}   // kartAccessStatus

// ---------------------------------------------------------------------------
bool NightBridge::pollStatus(std::string &out)
{
#ifdef __EMSCRIPTEN__
    if (!(bool)EM_ASM_INT({ return globalThis.__solrallyStatusReady ? 1 : 0; }))
        return false;

    EM_ASM({
        const buf = $0;
        const msg = globalThis.__solrallyStatus || '';
        const enc = new TextEncoder();
        for (let i = 0; i < 2048; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(msg), buf);
        globalThis.__solrallyStatusReady = 0;
        globalThis.__solrallyStatus = '';
    }, (int)s_status_buf);

    out = std::string(s_status_buf);
    return true;
#else
    (void)out;
    return false;
#endif
}   // pollStatus

// ---------------------------------------------------------------------------
bool NightBridge::pollLeaderboard(std::string &out)
{
#ifdef __EMSCRIPTEN__
    // Issue a query only when none is in flight. Without this guard every
    // poll would stack another RPC round trip on the same leaderboard.
    EM_ASM({
        if (globalThis.__solrallyLinesPending) return;
        globalThis.__solrallyLinesPending = 1;
        const buf = $0;
        const put = function (txt) {
            globalThis.__solrallyLinesPending = 0;
            const enc = new TextEncoder();
            for (let i = 0; i < 32768; i++) HEAPU8[buf + i] = 0;
            HEAPU8.set(enc.encode(txt), buf);
            globalThis.__solrallyLinesReady = 1;
        };
        if (!globalThis.solrallyArkiv) { put('__ERROR__ Neon module not loaded'); return; }
        globalThis.solrallyArkiv.leaderboardLines().then(put).catch(function (e) { put('__ERROR__ ' + String(e).slice(0, 120)); });
    }, (int)s_line_buf);

    if (!(bool)EM_ASM_INT({ return globalThis.__solrallyLinesReady ? 1 : 0; }))
        return false;   // still in flight; try again next poll

    EM_ASM({ globalThis.__solrallyLinesReady = 0; });
    out = std::string(s_line_buf);
    return true;
#else
    (void)out;
    return false;
#endif
}   // pollLeaderboard

// ---------------------------------------------------------------------------
void NightBridge::publishRaceResult(const std::string &track,
                                    const std::string &track_id,
                                    const std::string &kart,
                                    const std::string &player,
                                    float                lap_time_ms)
{
    s_race_track    = track;
    s_race_track_id = track_id;
    s_race_kart     = kart;
    s_race_player   = player;
    s_race_lap_ms   = lap_time_ms;
    s_race_valid    = true;
}   // publishRaceResult

// ---------------------------------------------------------------------------
bool NightBridge::hasRaceResult()
{
    return s_race_valid;
}   // hasRaceResult

// ---------------------------------------------------------------------------
std::string NightBridge::raceTrack()
{
    return s_race_track;
}   // raceTrack

// ---------------------------------------------------------------------------
void NightBridge::clearRaceResult()
{
    s_race_valid = false;
}   // clearRaceResult

// ---------------------------------------------------------------------------
void NightBridge::submitRaceResult()
{
#ifdef __EMSCRIPTEN__
    // NB: every comma below sits inside a call's parentheses. EM_ASM takes
    // its code as a single macro parameter stringized with #, and braces do
    // not protect commas from the preprocessor -- only parentheses do. So
    // the result object has to be a call argument, never a `const x = {...}`.
    EM_ASM({
        const api = globalThis.solrallyArkiv;
        if (!api) {
            globalThis.__solrallyStatus = 'Neon DB module not loaded';
            globalThis.__solrallyStatusReady = 1;
            return;
        }
        api.submitRaceResult({
            trackId: api.readCString($2),
            track: api.readCString($0),
            kart: api.readCString($1),
            player: api.readCString($4),
            mode: 'Race',
            position: 1,
            lapTimeMs: $3,
            finishedAt: new Date().toISOString()
        }).then(function (r) {
            console.log('submitRaceResult resolved', r);
            // db.js returns "local-..." when the Neon INSERT fails and the
            // lap is only saved in this browser. Never call that a Neon
            // record -- it is the reason a "recorded" lap looked missing.
            const tx = String((r && r.txHash) || '');
            const who = String((r && r.player) || '') || '?';
            const where = String((r && r.track) || '') || '?';
            const head = tx.indexOf('local-') === 0
                ? 'Neon unavailable - lap queued for retry'
                : 'Recorded on Neon';
            globalThis.__solrallyStatus = head + ': ' + who + ' / ' + where +
                '. Tx ' + tx.slice(0, 18) + '...';
            globalThis.__solrallyStatusReady = 1;
        }).catch(function (e) {
            globalThis.__solrallyStatus = 'Submit failed: ' + String(e).slice(0, 90);
            globalThis.__solrallyStatusReady = 1;
        });
    }, (int)s_race_track.c_str(), (int)s_race_kart.c_str(),
       (int)s_race_track_id.c_str(), (double)s_race_lap_ms,
       (int)s_race_player.c_str());
#endif
}   // submitRaceResult

// ---------------------------------------------------------------------------
std::string NightBridge::connectedAccount()
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const buf = $0;
        const api = globalThis.solrallyArkiv;
        const addr = api ? (api.getAccount() || '') : '';
        const enc = new TextEncoder();
        for (let i = 0; i < 1024; i++) HEAPU8[buf + i] = 0;
        HEAPU8.set(enc.encode(addr), buf);
    }, (int)s_addr_buf);

    return std::string(s_addr_buf);
#else
    return std::string();
#endif
}   // connectedAccount

// ---------------------------------------------------------------------------
void NightBridge::setNickname(const std::string &nickname)
{
#ifdef __EMSCRIPTEN__
    EM_ASM({
        const api = globalThis.solrallyArkiv;
        if (!api) return;
        // Menu/profile adoption only mirrors the name into JS. It must not call
        // setNickname(), which would clear the pending first-time gate.
        if (typeof api.syncNickname === 'function')
            api.syncNickname(api.readCString($0));
        else api.setNickname(api.readCString($0));
    }, (int)nickname.c_str());
#endif
}   // setNickname

// ---------------------------------------------------------------------------
void NightBridge::adoptSignedInIdentity()
{
    const std::string nick = AccountStore::currentNickname();
    if (nick.empty()) return;

    // This runs from whichever screen is on top, so it cannot rely on a
    // ribbon selection. Fall back to the first profile if needed.
    PlayerProfile *player = PlayerManager::getCurrentPlayer();
    if (player == NULL && PlayerManager::get()->getNumPlayers() > 0)
        player = PlayerManager::get()->getPlayer(0);
    if (player == NULL) return;

    if (player->getName() != StringUtils::toWString(nick))
    {
        player->setName(StringUtils::toWString(nick));
        PlayerManager::get()->setCurrentPlayer(player);
        PlayerManager::get()->save();
    }

    // Keep the JS-side record stamping in sync with the profile the player
    // actually sees in the menu.
    NightBridge::setNickname(nick);
}   // adoptSignedInIdentity
