// In-game room screen -- see the header for why the network work is in JS.

#include "states_screens/multiplayer_room.hpp"

#include "config/player_manager.hpp"
#include "config/player_profile.hpp"
#include "guiengine/widgets/list_widget.hpp"
#include "states_screens/state_manager.hpp"
#include "utils/multiplayer_bridge.hpp"
#include "utils/string_utils.hpp"
#include "utils/translation.hpp"

#include <cstdlib>
#include <sstream>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerRoom* MultiplayerRoom::s_instance = NULL;

// ---------------------------------------------------------------------------
MultiplayerRoom::MultiplayerRoom() : Screen("multiplayer_room.stkgui")
{
    m_name = NULL;
    m_code = NULL;
    m_track = NULL;
    m_laps = NULL;
    m_players = NULL;
    m_quality = NULL;
    m_create = NULL;
    m_join = NULL;
    m_ready = NULL;
    m_start = NULL;
    m_leave = NULL;
    m_roster = NULL;
    m_status = NULL;

    // GUIEngine::switchToScreen() only displays screens that are in its
    // registry. Screens normally get here through ScreenSingleton::getInstance();
    // this one is created directly by the main menu, so register it explicitly.
    GUIEngine::addScreenToList(this);
    s_instance = this;
}   // MultiplayerRoom

// ---------------------------------------------------------------------------
void MultiplayerRoom::loadedFromFile()
{
    m_name    = getWidget<GUIEngine::TextBoxWidget>("name");
    m_code    = getWidget<GUIEngine::TextBoxWidget>("code");
    m_track   = getWidget<GUIEngine::SpinnerWidget>("track");
    m_laps    = getWidget<GUIEngine::SpinnerWidget>("laps");
    m_players = getWidget<GUIEngine::SpinnerWidget>("max_players");
    m_quality = getWidget<GUIEngine::SpinnerWidget>("quality");
    m_create  = getWidget<GUIEngine::ButtonWidget>("create");
    m_join    = getWidget<GUIEngine::ButtonWidget>("join");
    m_ready   = getWidget<GUIEngine::ButtonWidget>("ready");
    m_start   = getWidget<GUIEngine::ButtonWidget>("start");
    m_leave   = getWidget<GUIEngine::ButtonWidget>("leave");
    m_roster  = getWidget<GUIEngine::ListWidget>("roster");
    m_status  = getWidget<GUIEngine::LabelWidget>("status");

    if (m_track != NULL)
    {
        m_track->clearLabels();
        m_track->addLabel(_("Ravenbridge Mansion"));
        m_track->addLabel(_("Snow Peak"));
        m_track->setValue(0);
    }
    if (m_quality != NULL)
    {
        m_quality->clearLabels();
        m_quality->addLabel(_("Low"));
        m_quality->addLabel(_("Medium"));
        m_quality->addLabel(_("High"));
        m_quality->setValue(0);
    }
}   // loadedFromFile

// ---------------------------------------------------------------------------
void MultiplayerRoom::beforeAddingWidget()
{
    if (m_roster != NULL)
    {
        m_roster->clearColumns();
        m_roster->addColumn(_("Racer"), 1);
    }
}   // beforeAddingWidget

// ---------------------------------------------------------------------------
void MultiplayerRoom::init()
{
    if (m_name != NULL && m_name->getText().empty())
    {
        PlayerProfile* profile = PlayerManager::getCurrentPlayer();
        if (profile != NULL)
            m_name->setText(profile->getName());
        else
            m_name->setText(L"RACER");
    }
    setStatus("Enter a name, then Create or Join a room.");
    refreshUi();

    // Without an explicit focus this screen has no keyboard entry point.
    if (m_create != NULL && m_create->isActivated())
        m_create->setFocusForPlayer(PLAYER_ID_GAME_MASTER);
    else if (m_name != NULL)
        m_name->setFocusForPlayer(PLAYER_ID_GAME_MASTER);
}   // init

// ---------------------------------------------------------------------------
void MultiplayerRoom::setStatus(const std::string& text)
{
    if (m_status != NULL)
        m_status->setText(StringUtils::toWString(text), false);
}   // setStatus

// ---------------------------------------------------------------------------
void MultiplayerRoom::refreshUi()
{
    std::string blob;
    if (!MultiplayerBridge::pollRoomUi(blob))
        return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line))
        lines.push_back(line);

    if (lines.size() < 7)
        return;

    setStatus(lines[0]);
    const std::string& code = lines[1];
    const std::string& track = lines[2];
    const std::string& quality = lines[3];
    const int laps = atoi(lines[4].c_str());
    const bool in_room = lines[5] == "1";
    const bool is_host = lines[6] == "1";

    if (!code.empty() && m_code != NULL)
        m_code->setText(StringUtils::toWString(code));

    // The host's settings arrive with the welcome/start snapshot; mirror them
    // so a joiner sees the real room configuration.
    if (m_track != NULL)
    {
        if (track == "snow_peak") m_track->setValue(1);
        else                      m_track->setValue(0);
    }
    if (m_laps != NULL && laps >= 1 && laps <= 5)
        m_laps->setValue(laps);
    if (m_quality != NULL)
    {
        if (quality == "mid")       m_quality->setValue(1);
        else if (quality == "high") m_quality->setValue(2);
        else                        m_quality->setValue(0);
    }

    if (m_create != NULL) m_create->setActive(!in_room);
    if (m_join != NULL)   m_join->setActive(!in_room);
    if (m_ready != NULL)  m_ready->setActive(in_room);
    if (m_start != NULL)  m_start->setActive(in_room && is_host);
    if (m_leave != NULL)  m_leave->setActive(in_room);

    if (m_roster != NULL)
    {
        m_roster->clear();
        if (lines.size() <= 7)
        {
            m_roster->addItem("empty", { GUIEngine::ListWidget::ListCell
                (in_room ? _("Waiting for racers...") : _("Not in a room"), -1, 1, false) });
        }
        else
        {
            for (size_t i = 7; i < lines.size(); i++)
            {
                if (lines[i].empty()) continue;
                m_roster->addItem(StringUtils::toString(i),
                    { GUIEngine::ListWidget::ListCell(lines[i].c_str(), -1, 1, false) });
            }
        }
    }
}   // refreshUi

// ---------------------------------------------------------------------------
void MultiplayerRoom::onUpdate(float dt)
{
    (void)dt;
    refreshUi();
}   // onUpdate

// ---------------------------------------------------------------------------
void MultiplayerRoom::eventCallback(GUIEngine::Widget* /*widget*/,
                                    const std::string& name,
                                    const int /*playerID*/)
{
    if (name == "back")
    {
        MultiplayerBridge::uiLeaveRoom();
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
    }
    else if (name == "join")
    {
        std::string player = m_name != NULL
            ? StringUtils::wideToUtf8(m_name->getText()) : std::string("RACER");
        if (player.empty()) player = "RACER";
        std::string code = m_code != NULL
            ? StringUtils::wideToUtf8(m_code->getText()) : std::string();
        MultiplayerBridge::uiJoin(code, player,
            qualityId(m_quality != NULL ? m_quality->getValue() : 0));
    }
    else if (name == "ready")
    {
        MultiplayerBridge::uiSetReady();
    }
    else if (name == "start")
    {
        MultiplayerBridge::uiStartRace();
    }
    else if (name == "leave")
    {
        MultiplayerBridge::uiLeaveRoom();
    }
}   // eventCallback

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: run the same handler a button press runs.
 *  0=create 1=join 2=ready 3=start 4=leave 5=back */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpAction(int action)
{
    const char* name = NULL;
    switch (action)
    {
        case 0: name = "create"; break;
        case 1: name = "join";   break;
        case 2: name = "ready";  break;
        case 3: name = "start";  break;
        case 4: name = "leave";  break;
        case 5: name = "back";   break;
        default: return;
    }
    MultiplayerRoom::getShared()->eventCallback(NULL, std::string(name), 0);
}   // solrallyMpAction
#endif
