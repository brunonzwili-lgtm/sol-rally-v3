// Create Room screen implementation.

#include "states_screens/multiplayer_create.hpp"

#include "config/player_manager.hpp"
#include "config/player_profile.hpp"
#include "config/user_config.hpp"
#include "states_screens/multiplayer_kart_selection.hpp"
#include "states_screens/multiplayer_room.hpp"
#include "states_screens/state_manager.hpp"
#include "utils/multiplayer_bridge.hpp"
#include "utils/string_utils.hpp"

#include <cstdlib>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerCreate* MultiplayerCreate::s_instance = NULL;

// ---------------------------------------------------------------------------
MultiplayerCreate::MultiplayerCreate() : Screen("multiplayer_create.stkgui")
{
    m_name = NULL;
    m_track = NULL;
    m_laps = NULL;
    m_quality = NULL;
    m_players = NULL;
    m_status = NULL;
    m_waiting = false;

    GUIEngine::addScreenToList(this);
    s_instance = this;
}

// ---------------------------------------------------------------------------
void MultiplayerCreate::loadedFromFile()
{
    m_name    = getWidget<GUIEngine::TextBoxWidget>("name");
    m_track   = getWidget<GUIEngine::SpinnerWidget>("track");
    m_laps    = getWidget<GUIEngine::SpinnerWidget>("laps");
    m_quality = getWidget<GUIEngine::SpinnerWidget>("quality");
    m_players = getWidget<GUIEngine::SpinnerWidget>("max_players");
    m_status  = getWidget<GUIEngine::LabelWidget>("status");

    if (m_track != NULL)
    {
        m_track->clearLabels();
        m_track->addLabel(L"Ravenbridge Mansion");
        m_track->addLabel(L"Snow Peak");
        m_track->setValue(0);
    }
    if (m_quality != NULL)
    {
        m_quality->clearLabels();
        m_quality->addLabel(L"Low");
        m_quality->addLabel(L"Medium");
        m_quality->addLabel(L"High");
        m_quality->setValue(0);
    }
}

// ---------------------------------------------------------------------------
void MultiplayerCreate::init()
{
    m_waiting = false;
    if (m_name != NULL && m_name->getText().empty())
    {
        PlayerProfile* profile = PlayerManager::getCurrentPlayer();
        if (profile != NULL)
            m_name->setText(profile->getName());
        else
            m_name->setText(L"HOST");
    }
    if (m_status != NULL)
        m_status->setText(L"Choose a track, then create the room.", false);

    if (m_name != NULL)
        m_name->setFocusForPlayer(PLAYER_ID_GAME_MASTER);
}

// ---------------------------------------------------------------------------
void MultiplayerCreate::onUpdate(float dt)
{
    (void)dt;
    if (!m_waiting) return;
    if (!MultiplayerBridge::roomUiInRoom()) return;

    // The Worker assigned a code. Choose a kart, then enter the lobby.
    m_waiting = false;
    MultiplayerKartSelection* selection = MultiplayerKartSelection::getShared();
    selection->setMultiplayer(false);
    selection->setFromOverworld(false);
    StateManager::get()->replaceTopMostScreen(selection);
}

// ---------------------------------------------------------------------------
void MultiplayerCreate::eventCallback(GUIEngine::Widget* /*widget*/,
                                      const std::string& name,
                                      const int /*playerID*/)
{
    if (name == "back")
    {
        StateManager::get()->popMenu();
    }
    else if (name == "create")
    {
        std::string player = m_name != NULL
            ? StringUtils::wideToUtf8(m_name->getText()) : std::string("HOST");
        if (player.empty()) player = "HOST";

        MultiplayerBridge::uiCreate(player,
            m_players != NULL ? m_players->getValue() : 5,
            trackId(m_track != NULL ? m_track->getValue() : 0),
            qualityId(m_quality != NULL ? m_quality->getValue() : 0),
            m_laps != NULL ? m_laps->getValue() : 3);

        m_waiting = true;
        if (m_status != NULL)
            m_status->setText(L"Creating room...", false);
    }
}

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: 0 = create room, 1 = back. */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpCreateAction(int action)
{
    MultiplayerCreate* screen = MultiplayerCreate::getShared();
    const char* name = action == 0 ? "create" : (action == 1 ? "back" : NULL);
    if (name != NULL)
        screen->eventCallback(NULL, std::string(name), 0);
}   // solrallyMpCreateAction
#endif
