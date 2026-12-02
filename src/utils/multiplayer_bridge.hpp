//
//  SuperTuxKart - a fun racing game with go-kart
//  Copyright (C) 2026 SuperTuxKart-Team
//
//  This program is free software; you can redistribute it and/or
//  modify it under the terms of the GNU General Public License
//  as published by the Free Software Foundation; either version 3
//  of the License, or (at your option) any later version.
//

#ifndef HEADER_MULTIPLAYER_BRIDGE_HPP
#define HEADER_MULTIPLAYER_BRIDGE_HPP

#include <string>

/** \brief Bridge between the browser room client and the race engine.
 *
 *  Follows the same non-blocking convention as NightBridge: JavaScript is
 *  async, so data crosses through globalThis and C++ polls it once per frame.
 *
 *  JavaScript side (wasm/web/multiplayer.js) owns:
 *    globalThis.__stkMpUiVersion / __stkMpUiBlob -> room screen snapshot
 *    globalThis.__stkMpStart  = {track, laps, kart} -> consumed to launch a race
 *    globalThis.__stkMpBuf    = flat Float32 array of remote kart states
 *    globalThis.solrallyMp.publishLocalState(...) -> receives our state
 *
 *  On a native build every method is a no-op, so call sites need no #ifdef.
 */
class MultiplayerBridge
{
public:
    /** Called once per rendered frame from MainLoop::run(). */
    static void update();

    /** True while a room-backed race is active. */
    static bool isActive();

    // ---- Room screen actions (called by the in-game GUI) -----------------

    static void uiCreate(const std::string& name, int max_players,
                         const std::string& track, const std::string& quality,
                         int laps);
    static void uiJoin(const std::string& code, const std::string& name,
                       const std::string& quality);

    /** Full room creation used by the unified multiplayer screen. */
    static void uiCreateRoom(const std::string& name,
                             const std::string& room_name, bool is_public,
                             int max_players, const std::string& track,
                             const std::string& quality, int laps,
                             bool auto_start, const std::string& kart,
                             const std::string& identity,
                             const std::string& mode = "race",
                             int time_target = 0, int stake_usdc = 0,
                             const std::string& entry = "free");
    static void uiJoinRoom(const std::string& code, const std::string& name,
                           const std::string& quality,
                           const std::string& identity,
                           const std::string& entry = "free");
    static void uiQuickJoin(const std::string& name, const std::string& quality,
                            const std::string& identity,
                            const std::string& entry = "free");
    static void uiJoinSelected(const std::string& code, const std::string& name,
                               const std::string& quality,
                               const std::string& identity);
    static void uiSetKart(const std::string& kart);
    static void uiSetTrack(const std::string& track, int laps);
    static void uiSetReady();
    static void uiStartRace();
    static void uiRematch();
    static void uiCloseRoom();
    static void uiCopyCode();
    static void uiShareLink();
    static void uiLeaveRoom();

    /** Ask JS for the open-room list (Find Game screen). */
    static void uiBrowse();

    /** Room code from an invitation link (?room=CODE), if any. */
    static std::string getInviteCode();

    /** Copy the current room snapshot out of JS. Returns true only when the
     *  version changed since the last call, so callers can avoid rebuilding
     *  widgets on every frame. On native this always returns false. */
    static bool pollRoomUi(std::string& out);

    /** Copy the server-browser snapshot out of JS. */
    static bool pollBrowserUi(std::string& out);

    /** Read whether JS reports an active room without consuming the snapshot. */
    static bool roomUiInRoom();

    /** Remember the kart chosen in the multiplayer kart-selection screen. */
    static void setLocalKart(const std::string& ident);
    static std::string getLocalKart();

    /** Drop remote ghosts and the pending race request (used on leave). */
    static void resetRace();

private:
    static void pollStartRequest();
    static void pollRemoteStates();
    static void updateGhostKarts(float dt);
    static void publishLocalState();
    static void expireStaleKarts();

    static void startNetworkRace(const std::string& track, int laps,
                                 const std::string& mode = "race",
                                 float time_target = 0.0f);
    static void ensureGhostKart(int server_id, const std::string& ident,
                                const std::string& name, float hue);
};

#endif
