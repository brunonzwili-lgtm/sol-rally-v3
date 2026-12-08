// Online kart picker: after the normal kart commit, publish the choice and
// open the room lobby instead of RaceSetupScreen.

#include "states_screens/multiplayer_kart_selection.hpp"

#include "config/user_config.hpp"
#include "states_screens/multiplayer_lobby.hpp"
#include "states_screens/multiplayer_room.hpp"
#include "utils/multiplayer_bridge.hpp"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerKartSelection* MultiplayerKartSelection::s_instance = NULL;

// ---------------------------------------------------------------------------
MultiplayerKartSelection::MultiplayerKartSelection()
{
    GUIEngine::addScreenToList(this);
    s_instance = this;
}   // MultiplayerKartSelection

// ---------------------------------------------------------------------------
void MultiplayerKartSelection::afterKartsChosen()
{
    // The stock allPlayersDone() wrote the confirmed ident here for player 0.
    MultiplayerBridge::setLocalKart(UserConfigParams::m_default_kart);

    m_from_overworld = false;
    m_go_to_overworld_next = false;

    MultiplayerLobby* lobby = MultiplayerLobby::getShared();
    if (lobby != NULL && lobby->hasPending()) {
        // A lobby-driven create/join picked the kart here; continue with the
        // auto/default kart instead of re-opening a kart picker.
        lobby->proceedAfterKartChoice(UserConfigParams::m_default_kart);
        return;
    }

    MultiplayerRoom::getShared()->push();
}   // afterKartsChosen

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: confirm the selected kart exactly like the GUI button. */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpKartConfirm()
{
    MultiplayerKartSelection* screen = MultiplayerKartSelection::getShared();
    if (screen != NULL) screen->confirmSelection();
}   // solrallyMpKartConfirm
#endif
