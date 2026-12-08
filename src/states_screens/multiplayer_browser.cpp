// Find Game screen implementation. The Worker list is poll-based because the
// browser does the fetch asynchronously; C++ only mirrors the snapshot.

#include "states_screens/multiplayer_browser.hpp"

#include "config/player_manager.hpp"
#include "config/player_profile.hpp"
#include "config/user_config.hpp"
#include "states_screens/multiplayer_create.hpp"
#include "states_screens/multiplayer_kart_selection.hpp"
#include "states_screens/multiplayer_room.hpp"
#include "states_screens/state_manager.hpp"
#include "utils/multiplayer_bridge.hpp"
#include "utils/string_utils.hpp"

#include <sstream>
#include <vector>

// ---------------------------------------------------------------------------
MultiplayerBrowser::MultiplayerBrowser()
    : Screen("multiplayer_browser.stkgui")
{
    m_name = NULL;
    m_code = NULL;
    m_rooms = NULL;
    m_status = NULL;
    m_join = NULL;

    GUIEngine::addScreenToList(this);
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::loadedFromFile()
{
    m_name   = getWidget<GUIEngine::TextBoxWidget>("name");
    m_code   = getWidget<GUIEngine::TextBoxWidget>("code");
    m_rooms  = getWidget<GUIEngine::ListWidget>("rooms");
    m_status = getWidget<GUIEngine::LabelWidget>("status");
    m_join   = getWidget<GUIEngine::ButtonWidget>("join");
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::init()
{
    if (m_name != NULL && m_name->getText().empty())
    {
        PlayerProfile* profile = PlayerManager::getCurrentPlayer();
        if (profile != NULL)
            m_name->setText(profile->getName());
        else
            m_name->setText(L"RACER");
    }
    if (m_status != NULL)
        m_status->setText(L"Loading open rooms...", false);
    MultiplayerBridge::uiBrowse();

    if (m_code != NULL)
        m_code->setFocusForPlayer(PLAYER_ID_GAME_MASTER);
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::refreshUi()
{
    std::string blob;
    if (!MultiplayerBridge::pollBrowserUi(blob)) return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line)) lines.push_back(line);

    if (lines.empty()) return;
    if (m_status != NULL)
        m_status->setText(StringUtils::toWString(lines[0]), false);

    if (m_rooms == NULL) return;
    m_rooms->clear();
    for (size_t i = 1; i < lines.size(); i++)
    {
        std::vector<std::string> parts;
        std::istringstream fields(lines[i]);
        std::string part;
        while (std::getline(fields, part, '|')) parts.push_back(part);
        if (parts.empty() || parts[0].empty()) continue;

        std::string label = parts[0];
        if (parts.size() > 1) label += "  " + parts[1];
        if (parts.size() > 4) label += "  " + parts[4];
        m_rooms->addItem(parts[0],
            { GUIEngine::ListWidget::ListCell(label.c_str(), -1, 1, false) });
    }
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::joinCode(const std::string& code)
{
    if (code.empty())
    {
        if (m_status != NULL)
            m_status->setText(L"Enter or select a room code first.", false);
        return;
    }

    std::string player = m_name != NULL
        ? StringUtils::wideToUtf8(m_name->getText()) : std::string("RACER");
    if (player.empty()) player = "RACER";
    MultiplayerBridge::uiJoin(code, player, "low");

    // Pick a kart before entering the lobby, so the race uses it.
    MultiplayerKartSelection* selection = MultiplayerKartSelection::getShared();
    selection->setMultiplayer(false);
    selection->setFromOverworld(false);
    selection->push();
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::onUpdate(float dt)
{
    (void)dt;
    refreshUi();
}

// ---------------------------------------------------------------------------
void MultiplayerBrowser::eventCallback(GUIEngine::Widget* /*widget*/,
                                       const std::string& name,
                                       const int /*playerID*/)
{
    if (name == "back")
    {
        StateManager::get()->popMenu();
    }
    else if (name == "refresh")
    {
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "create")
    {
        MultiplayerCreate::getShared()->push();
    }
    else if (name == "join")
    {
        std::string code = m_code != NULL
            ? StringUtils::wideToUtf8(m_code->getText()) : std::string();
        joinCode(code);
    }
    else if (name == "rooms")
    {
        if (m_rooms != NULL) joinCode(m_rooms->getSelectionInternalName());
    }
}
