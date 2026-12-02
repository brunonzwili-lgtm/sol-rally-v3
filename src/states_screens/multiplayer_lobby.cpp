// One in-game screen for the full online multiplayer flow. The browser owns
// the socket (wasm/web/multiplayer.js); this screen only sends bridge actions
// and renders the snapshots JavaScript publishes.

#include "states_screens/multiplayer_lobby.hpp"

#include "config/player_manager.hpp"
#include "config/player_profile.hpp"
#include "config/user_config.hpp"
#include "graphics/irr_driver.hpp"
#include "guiengine/engine.hpp"
#include "guiengine/skin.hpp"
#include "io/file_manager.hpp"
#include "karts/kart_properties.hpp"
#include "karts/kart_properties_manager.hpp"
#include "states_screens/state_manager.hpp"
#include "tracks/track.hpp"
#include "tracks/track_manager.hpp"
#include "utils/multiplayer_bridge.hpp"
#include "utils/night_bridge.hpp"
#include "utils/string_utils.hpp"
#include "utils/translation.hpp"

#include <cctype>
#include <cstdlib>
#include <sstream>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif

MultiplayerLobby* MultiplayerLobby::s_instance = NULL;

// ---------------------------------------------------------------------------
/** Keep the host's room name tidy without inventing one for them. The Worker
 *  also clamps to 32 characters, so the GUI applies the same limit. */
static std::string trimmedRoomName(const std::string& input)
{
    size_t begin = 0;
    size_t end = input.size();
    while (begin < end && std::isspace((unsigned char)input[begin])) begin++;
    while (end > begin && std::isspace((unsigned char)input[end - 1])) end--;
    return input.substr(begin, end - begin).substr(0, 32);
}   // trimmedRoomName

// ---------------------------------------------------------------------------
/** Sprite indexes in the Active Rooms icon bank. Keep in sync with init(). */
enum RoomIcon
{
    ROOM_ICON_WAITING = 0,
    ROOM_ICON_AVAILABLE,
    ROOM_ICON_FULL,
    ROOM_ICON_ARROW
};   // RoomIcon

// ---------------------------------------------------------------------------
MultiplayerLobby::MultiplayerLobby() : Screen("multiplayer_lobby.stkgui")
{
    for (int i = 0; i < 6; i++) m_views[i] = NULL;
    m_landing_status = NULL; m_name = NULL; m_code = NULL; m_entry = NULL;
    m_browse_status = NULL; m_browse_detail = NULL; m_rooms = NULL;
    m_room_icons = NULL; m_browse_empty_icon = NULL;
    m_browse_empty_title = NULL; m_browse_empty_hint = NULL;
    m_create_status = NULL; m_room_name = NULL; m_is_public = NULL;
    m_auto_start = NULL; m_track = NULL; m_laps = NULL; m_quality = NULL;
    m_seats = NULL; m_mode = NULL; m_time_target = NULL; m_stake = NULL;
    m_track_preview = NULL;
    m_kart_status = NULL; m_karts = NULL;
    m_room_title = NULL; m_room_status = NULL; m_countdown = NULL;
    m_room_code = NULL; m_track_info = NULL; m_lobby_preview = NULL;
    m_roster = NULL; m_result_list = NULL;
    m_kart_locks_ready = false;
    m_view = VIEW_LANDING;
    m_pending = PENDING_NONE;
    m_last_in_room = false;
    m_last_phase = "";
    m_text_colors_overridden = false;

    // GUIEngine::switchToScreen() only shows registered screens.
    GUIEngine::addScreenToList(this);
    s_instance = this;
}   // MultiplayerLobby

// ---------------------------------------------------------------------------
/** Skin text colors are global, so whiten them only while this screen is
 *  active and remember the previous values for tearDown(). */
void MultiplayerLobby::applyWhiteText()
{
    if (m_text_colors_overridden) return;

    static const char* names[TEXT_COLOR_COUNT] =
    {
        "text::neutral", "text::focused", "brighttext::neutral",
        "emphasis_text::neutral", "emphasis_text::focused"
    };

    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        m_old_text_colors[i] = GUIEngine::Skin::getColor(names[i]);

    const irr::video::SColor white(255, 255, 255, 255);
    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        GUIEngine::Skin::setConfigColor(names[i], white);

    m_text_colors_overridden = true;
}   // applyWhiteText

// ---------------------------------------------------------------------------
void MultiplayerLobby::restoreTextColors()
{
    if (!m_text_colors_overridden) return;

    static const char* names[TEXT_COLOR_COUNT] =
    {
        "text::neutral", "text::focused", "brighttext::neutral",
        "emphasis_text::neutral", "emphasis_text::focused"
    };

    for (int i = 0; i < TEXT_COLOR_COUNT; i++)
        GUIEngine::Skin::setConfigColor(names[i], m_old_text_colors[i]);

    m_text_colors_overridden = false;
}   // restoreTextColors

// ---------------------------------------------------------------------------
void MultiplayerLobby::loadedFromFile()
{
    applyWhiteText();

    m_views[VIEW_LANDING] = getWidget<GUIEngine::Widget>("view_landing");
    m_views[VIEW_BROWSE]  = getWidget<GUIEngine::Widget>("view_browse");
    m_views[VIEW_CREATE]  = getWidget<GUIEngine::Widget>("view_create");
    m_views[VIEW_KART]    = getWidget<GUIEngine::Widget>("view_kart");
    m_views[VIEW_LOBBY]   = getWidget<GUIEngine::Widget>("view_lobby");
    m_views[VIEW_RESULTS] = getWidget<GUIEngine::Widget>("view_results");

    m_landing_status = getWidget<GUIEngine::LabelWidget>("landing_status");
    m_name = getWidget<GUIEngine::TextBoxWidget>("name");
    m_code = getWidget<GUIEngine::TextBoxWidget>("code");
    m_entry = getWidget<GUIEngine::SpinnerWidget>("entry");

    m_browse_status = getWidget<GUIEngine::LabelWidget>("browse_status");
    m_browse_detail = getWidget<GUIEngine::LabelWidget>("browse_detail");
    m_rooms = getWidget<GUIEngine::ListWidget>("rooms");
    m_browse_empty_icon = getWidget<GUIEngine::IconButtonWidget>("empty_state_icon");
    m_browse_empty_title = getWidget<GUIEngine::LabelWidget>("browse_empty_title");
    m_browse_empty_hint = getWidget<GUIEngine::LabelWidget>("browse_empty_hint");

    m_create_status = getWidget<GUIEngine::LabelWidget>("create_status");
    m_room_name = getWidget<GUIEngine::TextBoxWidget>("room_name");
    m_is_public = getWidget<GUIEngine::CheckBoxWidget>("is_public");
    m_auto_start = getWidget<GUIEngine::CheckBoxWidget>("auto_start");
    m_track = getWidget<GUIEngine::SpinnerWidget>("track");
    m_laps = getWidget<GUIEngine::SpinnerWidget>("laps");
    m_quality = getWidget<GUIEngine::SpinnerWidget>("quality");
    m_seats = getWidget<GUIEngine::SpinnerWidget>("seats");
    m_mode = getWidget<GUIEngine::SpinnerWidget>("mode");
    m_time_target = getWidget<GUIEngine::SpinnerWidget>("time_target");
    m_stake = getWidget<GUIEngine::SpinnerWidget>("stake");
    m_track_preview = getWidget<GUIEngine::IconButtonWidget>("track_preview");

    m_kart_status = getWidget<GUIEngine::LabelWidget>("kart_status");
    m_karts = getWidget<GUIEngine::DynamicRibbonWidget>("karts");

    m_room_title = getWidget<GUIEngine::LabelWidget>("room_title");
    m_room_status = getWidget<GUIEngine::LabelWidget>("room_status");
    m_countdown = getWidget<GUIEngine::LabelWidget>("countdown");
    m_room_code = getWidget<GUIEngine::LabelWidget>("room_code");
    m_track_info = getWidget<GUIEngine::LabelWidget>("track_info");
    m_lobby_preview = getWidget<GUIEngine::IconButtonWidget>("lobby_track_preview");
    m_roster = getWidget<GUIEngine::ListWidget>("roster");

    m_result_list = getWidget<GUIEngine::ListWidget>("result_list");

    m_track_ids.clear();
    if (m_track != NULL && track_manager != NULL)
    {
        m_track->clearLabels();
        for (unsigned int i = 0; i < track_manager->getNumberOfTracks(); i++)
        {
            const Track* t = track_manager->getTrack(i);
            if (t == NULL) continue;
            m_track_ids.push_back(t->getIdent());
            m_track->addLabel(t->getName());
        }
        if (!m_track_ids.empty())
        {
            for (size_t i = 0; i < m_track_ids.size(); i++)
                if (m_track_ids[i] == "ravenbridge_mansion") { m_track->setValue((int)i); break; }
        }
    }

    // Fill the item list here while the kart manager is loaded; the actual
    // display build is deferred to init(), when the ribbon has a real size.
    m_kart_ids.clear();
    if (m_karts != NULL && kart_properties_manager != NULL)
    {
        m_karts->clearItems();
        for (int i = 0; i < (int)kart_properties_manager->getNumberOfKarts(); i++)
        {
            const KartProperties* k = kart_properties_manager->getKartById(i);
            if (k == NULL) continue;
            m_kart_ids.push_back(k->getIdent());
            m_karts->addItem(k->getName(), k->getIdent(), k->getAbsoluteIconFile(),
                             0, GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
        }
    }
    if (m_quality != NULL)
    {
        m_quality->clearLabels();
        m_quality->addLabel(_("Low"));
        m_quality->addLabel(_("Medium"));
        m_quality->addLabel(_("High"));
        m_quality->setValue(0);
    }
    if (m_seats != NULL)
    {
        m_seats->clearLabels();
        m_seats->addLabel(_("2"));
        m_seats->addLabel(_("4"));
        m_seats->addLabel(_("6"));
        m_seats->addLabel(_("8"));
        m_seats->setValue(1);
    }
    if (m_mode != NULL)
    {
        m_mode->clearLabels();
        m_mode->addLabel(_("Race"));
        m_mode->addLabel(_("Lap Trial"));
        m_mode->setValue(0);
    }
    if (m_time_target != NULL)
    {
        m_time_target->clearLabels();
        for (int minutes = 1; minutes <= 15; minutes++)
            m_time_target->addLabel(StringUtils::toWString(
                StringUtils::toString(minutes) + " min"));
        m_time_target->setValue(2);   // 3 minutes
    }
    if (m_stake != NULL)
    {
        m_stake->clearLabels();
        m_stake->addLabel(_("Free"));
        for (int usdc = 1; usdc <= 25; usdc++)
            m_stake->addLabel(StringUtils::toWString(
                StringUtils::toString(usdc) + " USDC"));
        m_stake->setValue(0);
    }
    if (m_entry != NULL)
    {
        m_entry->clearLabels();
        m_entry->addLabel(_("Free entry"));
        m_entry->addLabel(_("Staked entry"));
        m_entry->setValue(0);
    }
    if (m_time_target != NULL) m_time_target->setActive(false);
    if (m_stake != NULL) m_stake->setActive(false);
    if (m_laps != NULL) m_laps->setValue(3);
    if (m_is_public != NULL) m_is_public->setState(true);
    if (m_auto_start != NULL) m_auto_start->setState(false);
    refreshPreview();
}   // loadedFromFile

// ---------------------------------------------------------------------------
void MultiplayerLobby::beforeAddingWidget()
{
    if (m_rooms != NULL)
    {
        // Active Rooms uses card rows with their own proportions; a plain
        // table header would break the card visual.
        m_rooms->clearColumns();
    }
    if (m_roster != NULL)
    {
        m_roster->clearColumns();
        m_roster->addColumn(_("Racer"), 3);
        m_roster->addColumn(_("Kart"), 3);
        m_roster->addColumn(_("Status"), 2);
    }
    if (m_result_list != NULL)
    {
        m_result_list->clearColumns();
        m_result_list->addColumn(_("Pos"), 1);
        m_result_list->addColumn(_("Racer"), 4);
        m_result_list->addColumn(_("Time"), 2);
    }
}   // beforeAddingWidget

// ---------------------------------------------------------------------------
void MultiplayerLobby::init()
{
    applyWhiteText();

    // The ribbon needs its final geometry, which is only available here.
    if (m_karts != NULL && !m_kart_ids.empty()) m_karts->updateItemDisplay();
    refreshKartLocks();

    // Active Rooms status/selection icons. The bank is owned by this screen
    // and handed to the list only after the widget has been added.
    if (m_rooms != NULL && m_room_icons == NULL)
    {
        static const char* room_icons[] =
        {
            "room_status_waiting.png",
            "room_status_available.png",
            "room_status_full.png",
            "room_arrow.png"
        };
        m_room_icons = new irr::gui::STKModifiedSpriteBank(GUIEngine::getGUIEnv());
        // STK list icons scale from font height times texture width; normalize
        // for 128px status art before applying the card scale below.
        m_room_icons->setScale(1.0f / 72.0f);
        m_room_icons->setTargetIconSize(128, 128);
        for (unsigned int i = 0; i < 4; i++)
        {
            irr::video::ITexture* tex = irr_driver->getTexture(
                file_manager->getAsset(FileManager::GUI_ICON, room_icons[i]));
            if (tex == NULL)
                tex = irr_driver->getTexture(file_manager->getAsset(
                    FileManager::GUI_ICON, "main_help.png"));
            m_room_icons->addTextureAsSprite(tex);
        }
        m_rooms->setIcons(m_room_icons, 1.8f);
    }

    setView(VIEW_LANDING);
    m_pending = PENDING_NONE;
    const std::string invite = MultiplayerBridge::getInviteCode();
    if (!invite.empty() && m_code != NULL && m_code->getText().empty())
        m_code->setText(StringUtils::toWString(invite));
    MultiplayerBridge::uiBrowse();
    refreshUi();
}   // init

// ---------------------------------------------------------------------------
void MultiplayerLobby::tearDown()
{
    if (m_rooms != NULL && m_room_icons != NULL) m_rooms->setIcons(NULL);
    delete m_room_icons;
    m_room_icons = NULL;
    restoreTextColors();
    Screen::tearDown();
}   // tearDown

// ---------------------------------------------------------------------------
void MultiplayerLobby::setView(View view)
{
    m_view = view;
    for (int i = 0; i < 6; i++)
    {
        if (m_views[i] == NULL) continue;
        m_views[i]->setVisible(i == (int)view);
        m_views[i]->setActive(i == (int)view);
    }
    // Do not change focus here. Unfocusing a widget in a sub-view that was just
    // hidden (or focusing a ribbon before a row is selected) crashes the widget
    // engine. A normal click or key event sets focus where it is needed.
}   // setView

// ---------------------------------------------------------------------------
void MultiplayerLobby::setStatus(const std::string& text)
{
    m_last_status = text;
    if (m_landing_status != NULL)
        m_landing_status->setText(StringUtils::toWString(text), false);
    if (m_create_status != NULL)
        m_create_status->setText(StringUtils::toWString(text), false);
    if (m_kart_status != NULL)
        m_kart_status->setText(StringUtils::toWString(text), false);
}   // setStatus

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::enteredRoomName() const
{
    if (m_room_name == NULL) return std::string();
    return trimmedRoomName(StringUtils::wideToUtf8(m_room_name->getText()));
}   // enteredRoomName

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::playerName() const
{
    std::string name = m_name != NULL
        ? StringUtils::wideToUtf8(m_name->getText()) : std::string();
    if (name.empty())
    {
        // The signed-in nickname is applied to the local profile at startup.
        // Fall back to it so the racer name is adopted even when the textbox
        // has not been filled in yet.
        name = NightBridge::connectedAccount();
        if (name.empty())
        {
            PlayerProfile* profile = PlayerManager::getCurrentPlayer();
            if (profile != NULL) name = StringUtils::wideToUtf8(profile->getName());
        }
    }
    if (name.empty()) name = "RACER";
    return name;
}   // playerName

// ---------------------------------------------------------------------------
std::string MultiplayerLobby::identity() const
{
    std::string id = NightBridge::connectedAccount();
    return id.empty() ? playerName() : id;
}   // identity

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshPreview()
{
    if (m_track == NULL || track_manager == NULL) return;
    int index = m_track->getValue();
    if (index < 0 || index >= (int)m_track_ids.size()) return;
    const Track* track = track_manager->getTrack(m_track_ids[index]);
    if (track == NULL) return;
    const std::string image = track->getScreenshotFile();
    if (m_track_preview != NULL)
        m_track_preview->setImage(image, GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
    if (m_lobby_preview != NULL)
        m_lobby_preview->setImage(image, GUIEngine::IconButtonWidget::ICON_PATH_TYPE_ABSOLUTE);
}   // refreshPreview

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshKartLocks()
{
    // Karts are cosmetic and every kart is selectable. There are no
    // entitlements to check, so this screen never rebuilds the ribbon with
    // lock badges.
}   // refreshKartLocks

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshBrowser()
{
    std::string blob;
    if (!MultiplayerBridge::pollBrowserUi(blob)) return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line)) lines.push_back(line);
    if (lines.empty()) return;

    if (m_browse_status != NULL)
        m_browse_status->setText(StringUtils::toWString(lines[0]), false);

    // Remember the highlighted room across silent refreshes so seat counts can
    // change without yanking the selection away from the player.
    std::string selected_code;
    if (m_rooms != NULL)
    {
        const int selected = m_rooms->getSelectionID();
        if (selected >= 0 && selected < (int)m_room_codes.size())
            selected_code = m_room_codes[selected];
    }

    m_room_codes.clear();
    m_room_details.clear();
    m_room_joinable.clear();

    if (m_rooms == NULL) return;
    m_rooms->clear();

    int selected_index = -1;
    int first_joinable = -1;
    for (size_t i = 1; i < lines.size(); i++)
    {
        std::vector<std::string> f;
        std::istringstream cells(lines[i]);
        std::string cell;
        while (std::getline(cells, cell, '|')) f.push_back(cell);
        if (f.size() < 10) continue;

        const std::string& code = f[0];
        const std::string& name = f[1];
        const std::string& host = f[2];
        const std::string& track = f[3];
        const std::string& quality = f[4];
        const int players = atoi(f[5].c_str());
        const int max_players = atoi(f[6].c_str());
        const std::string& laps = f[7];
        const std::string& phase = f[8];
        // f[9] is the public flag; the Worker already filters private rooms.

        const bool full = phase == "FULL" ||
            (max_players > 0 && players >= max_players);
        const bool joinable = !full &&
            (phase == "CREATED" || phase == "WAITING" || phase == "FULL");
        const std::string status = full ? "Full" :
            (phase == "CREATED" ? "Available" : "Waiting / Open");
        const int status_icon = full ? ROOM_ICON_FULL :
            (phase == "CREATED" ? ROOM_ICON_AVAILABLE : ROOM_ICON_WAITING);
        const std::string seats = StringUtils::toString(players) + " / " +
            StringUtils::toString(max_players);

        const int index = (int)m_room_codes.size();
        if (code == selected_code) selected_index = index;
        if (joinable && first_joinable < 0) first_joinable = index;

        m_room_codes.push_back(code);
        m_room_joinable.push_back(joinable ? 1 : 0);
        m_room_details.push_back("Host: " + host + "\nTrack: " + track +
            "\nSeats: " + seats + "\nLaps: " + laps + "  |  Pack: " + quality +
            "\nStatus: " + status + "\nCode: " + code);

        m_rooms->addItem(code, {
            GUIEngine::ListWidget::ListCell(
                StringUtils::toWString(name + "  [" + code + "]"),
                status_icon, 5, false),
            GUIEngine::ListWidget::ListCell(StringUtils::toWString(track), -1, 4, false),
            GUIEngine::ListWidget::ListCell(StringUtils::toWString(seats), -1, 2, true),
            GUIEngine::ListWidget::ListCell(StringUtils::toWString(status), -1, 3, true),
            GUIEngine::ListWidget::ListCell(L"", ROOM_ICON_ARROW, 1, true),
        });
    }

    if (selected_index < 0)
        selected_index = first_joinable >= 0 ? first_joinable :
            (m_room_codes.empty() ? -1 : 0);
    m_rooms->setSelectionID(selected_index);
    updateRoomSelection();
}   // refreshBrowser

// ---------------------------------------------------------------------------
void MultiplayerLobby::updateRoomSelection()
{
    const int selected = m_rooms != NULL ? m_rooms->getSelectionID() : -1;
    const bool has_room = selected >= 0 &&
        selected < (int)m_room_details.size();

    if (m_browse_detail != NULL)
    {
        m_browse_detail->setVisible(has_room);
        if (has_room)
            m_browse_detail->setText(StringUtils::toWString(
                m_room_details[selected]), false);
    }
    if (m_browse_empty_icon != NULL) m_browse_empty_icon->setVisible(!has_room);
    if (m_browse_empty_title != NULL) m_browse_empty_title->setVisible(!has_room);
    if (m_browse_empty_hint != NULL) m_browse_empty_hint->setVisible(!has_room);

    GUIEngine::ButtonWidget* join =
        getWidget<GUIEngine::ButtonWidget>("browse_join");
    if (join != NULL)
        join->setActive(has_room && m_room_joinable[selected] != 0);
}   // updateRoomSelection

// ---------------------------------------------------------------------------
void MultiplayerLobby::refreshUi()
{
    std::string blob;
    if (!MultiplayerBridge::pollRoomUi(blob)) return;

    std::vector<std::string> lines;
    std::istringstream in(blob);
    std::string line;
    while (std::getline(in, line)) lines.push_back(line);
    if (lines.size() < 16) return;

    const std::string& status = lines[0];
    const std::string& code = lines[1];
    const std::string& room_name = lines[2];
    const std::string& host = lines[3];
    const std::string& track = lines[4];
    const std::string& quality = lines[5];
    const int laps = atoi(lines[6].c_str());
    const std::string& phase = lines[7];
    const bool in_room = lines[8] == "1";
    const bool is_host = lines[9] == "1";
    const int max_players = atoi(lines[11].c_str());
    const int countdown = atoi(lines[13].c_str());
    const std::string& results = lines[14];

    std::string mode = "race";
    int time_target = 0;
    int stake_usdc = 0;
    std::string settlement;
    {
        std::vector<std::string> meta;
        std::istringstream meta_in(lines[15]);
        std::string field;
        while (std::getline(meta_in, field, '|')) meta.push_back(field);
        if (meta.size() > 0 && !meta[0].empty()) mode = meta[0];
        if (meta.size() > 1) time_target = atoi(meta[1].c_str());
        if (meta.size() > 2) stake_usdc = atoi(meta[2].c_str());
        if (meta.size() > 3) settlement = meta[3];
    }

    setStatus(status);
    if (m_room_status != NULL)
        m_room_status->setText(StringUtils::toWString(status), false);
    if (m_room_title != NULL)
        m_room_title->setText(StringUtils::toWString(
            room_name.empty() ? std::string("Multiplayer Room") : room_name), false);
    if (m_room_code != NULL)
        m_room_code->setText(StringUtils::toWString(
            code.empty() ? std::string("Room code: ----") : std::string("Room code: ") + code), false);
    if (m_track_info != NULL)
    {
        std::string info = "Track: " + track + "  |  Host: " + host;
        if (mode == "lap_trial")
            info += "  |  Lap Trial: " + StringUtils::toString(time_target / 60) + " min";
        else
            info += "  |  Laps: " + StringUtils::toString(laps);
        info += "  |  Pack: " + quality;
        if (stake_usdc > 0)
            info += "  |  Stake: " + StringUtils::toString(stake_usdc) + " USDC";
        else
            info += "  |  Free entry";
        if (!settlement.empty())
            info += "  |  " + settlement;
        m_track_info->setText(StringUtils::toWString(info), false);
    }
    if (m_countdown != NULL)
    {
        m_countdown->setText(countdown > 0
            ? StringUtils::toWString("Starting in " + StringUtils::toString(countdown))
            : L"", false);
    }

    if (in_room)
    {
        // Only jump to results on the transition; the player can then choose
        // "Back to lobby" without being pulled back here on the next poll.
        if (phase == "RESULTS" && m_last_phase != "RESULTS" && m_view != VIEW_RESULTS)
            setView(VIEW_RESULTS);
        else if (m_view != VIEW_LOBBY && m_view != VIEW_RESULTS)
            setView(VIEW_LOBBY);
    }
    m_last_in_room = in_room;
    m_last_phase = phase;

    // Match the spinner to the host's current track selection.
    for (size_t i = 0; i < m_track_ids.size(); i++)
        if (m_track_ids[i] == track && m_track != NULL) { m_track->setValue((int)i); break; }
    if (m_laps != NULL && laps >= 1 && laps <= 9) m_laps->setValue(laps);
    refreshPreview();

    // Button activation is driven by widget names so hidden views can never
    // receive focus.
    const bool can_ready = in_room && (phase == "WAITING" || phase == "FULL");
    getWidget<GUIEngine::ButtonWidget>("ready")->setActive(can_ready);
    getWidget<GUIEngine::ButtonWidget>("start")->setActive(in_room && is_host && can_ready);
    getWidget<GUIEngine::ButtonWidget>("rematch")->setActive(in_room && phase == "RESULTS");
    getWidget<GUIEngine::ButtonWidget>("close_room")->setActive(in_room && is_host);
    getWidget<GUIEngine::ButtonWidget>("change_track")->setActive(in_room && is_host && can_ready);
    getWidget<GUIEngine::ButtonWidget>("copy_code")->setActive(in_room);
    getWidget<GUIEngine::ButtonWidget>("share_link")->setActive(in_room);
    getWidget<GUIEngine::ButtonWidget>("results_rematch")->setActive(in_room && is_host && phase == "RESULTS");

    if (m_roster != NULL)
    {
        m_roster->clear();
        int occupied = 0;
        for (size_t i = 16; i < lines.size(); i++)
        {
            if (lines[i].empty()) continue;
            occupied++;
            std::vector<std::string> f;
            std::istringstream cells(lines[i]);
            std::string cell;
            while (std::getline(cells, cell, '|')) f.push_back(cell);
            std::string name = f.size() > 1 ? f[1] : "?";
            if (f.size() > 2 && f[2] == "HOST") name += " (HOST)";
            const std::string kart = f.size() > 4 ? f[4] : "";
            std::string state = f.size() > 3 && !f[3].empty() ? f[3] : "";
            if (f.size() > 5 && f[5] == "OFFLINE") state += " OFFLINE";
            m_roster->addItem(StringUtils::toString(i), {
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(name), -1, 3, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(kart), -1, 3, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(state), -1, 2, false),
            });
        }
        if (max_players > 0)
        {
            for (int i = occupied; i < max_players; i++)
            {
                m_roster->addItem("empty" + StringUtils::toString(i), {
                    GUIEngine::ListWidget::ListCell(L"Open seat", -1, 3, false),
                    GUIEngine::ListWidget::ListCell(L"-", -1, 3, false),
                    GUIEngine::ListWidget::ListCell(L"AVAILABLE", -1, 2, false),
                });
            }
        }
    }

    if (m_result_list != NULL && !results.empty())
    {
        m_result_list->clear();
        int position = 1;
        std::istringstream all(results);
        std::string entry;
        while (std::getline(all, entry, ','))
        {
            std::vector<std::string> f;
            std::istringstream parts(entry);
            std::string part;
            while (std::getline(parts, part, ':')) f.push_back(part);
            if (f.size() < 3) continue;
            std::string time_text = f[2] + " s";
            if (mode == "lap_trial" && f.size() > 3 && !f[3].empty())
                time_text = f[3] + " laps";
            m_result_list->addItem(f[0], {
                GUIEngine::ListWidget::ListCell(
                    StringUtils::toWString(StringUtils::toString(position++)), -1, 1, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(f[1]), -1, 4, false),
                GUIEngine::ListWidget::ListCell(StringUtils::toWString(time_text), -1, 2, false),
            });
        }
    }
}   // refreshUi

// ---------------------------------------------------------------------------
void MultiplayerLobby::onUpdate(float dt)
{
    (void)dt;
    refreshBrowser();
    refreshUi();
    refreshKartLocks();
}   // onUpdate

// ---------------------------------------------------------------------------
void MultiplayerLobby::chooseKartThen(Pending action, const std::string& code)
{
    m_pending = action;
    m_pending_code = code;
    refreshKartLocks();
    if (m_kart_status != NULL)
    {
        m_kart_status->setText(StringUtils::toWString(
            "Pick a kart, then confirm."), false);
    }
    setView(VIEW_KART);
}   // chooseKartThen

// ---------------------------------------------------------------------------
void MultiplayerLobby::runPending()
{
    std::string kart = m_karts != NULL
        ? m_karts->getSelectionIDString(PLAYER_ID_GAME_MASTER) : std::string();
    if (kart.empty())
    {
        setStatus("Pick a kart before continuing.");
        return;
    }
    MultiplayerBridge::uiSetKart(kart);

    const Pending action = m_pending;
    m_pending = PENDING_NONE;
    switch (action)
    {
        case PENDING_CREATE:
        {
            const std::string room_name = enteredRoomName();
            if (room_name.empty())
            {
                setView(VIEW_CREATE);
                setStatus("Enter a room name before creating.");
                break;
            }
            const std::string mode =
                m_mode != NULL && m_mode->getValue() == 1 ? "lap_trial" : "race";
            const int time_target = m_time_target != NULL && mode == "lap_trial"
                ? (m_time_target->getValue() + 1) * 60 : 0;
            const int stake_usdc = m_stake != NULL ? m_stake->getValue() : 0;
            const std::string entry =
                (m_entry != NULL && m_entry->getValue() == 1) || stake_usdc > 0
                    ? "staked" : "free";
            MultiplayerBridge::uiCreateRoom(
                playerName(),
                room_name,
                m_is_public == NULL || m_is_public->getState(),
                m_seats != NULL ? seatsValue(m_seats->getValue()) : 4,
                m_track != NULL && m_track->getValue() < (int)m_track_ids.size()
                    ? m_track_ids[m_track->getValue()] : "ravenbridge_mansion",
                m_quality != NULL ? qualityId(m_quality->getValue()) : "low",
                m_laps != NULL ? m_laps->getValue() : 3,
                m_auto_start != NULL && m_auto_start->getState(),
                kart, identity(), mode, time_target, stake_usdc, entry);
            break;
        }
        case PENDING_JOIN:
            MultiplayerBridge::uiJoinRoom(m_pending_code, playerName(),
                m_quality != NULL ? qualityId(m_quality->getValue()) : "low", identity(),
                m_entry != NULL && m_entry->getValue() == 1 ? "staked" : "free");
            break;
        case PENDING_QUICK_JOIN:
            MultiplayerBridge::uiQuickJoin(playerName(),
                m_quality != NULL ? qualityId(m_quality->getValue()) : "low", identity(),
                m_entry != NULL && m_entry->getValue() == 1 ? "staked" : "free");
            break;
        default:
            setView(VIEW_LOBBY);
            break;
    }
}   // runPending

// ---------------------------------------------------------------------------
void MultiplayerLobby::eventCallback(GUIEngine::Widget* /*widget*/,
                                     const std::string& name,
                                     const int /*playerID*/)
{
    if (name == "back")
    {
        if (m_view != VIEW_LANDING)
        {
            if (m_view == VIEW_LOBBY || m_view == VIEW_RESULTS) MultiplayerBridge::uiLeaveRoom();
            setView(VIEW_LANDING);
        }
        else
        {
            MultiplayerBridge::uiLeaveRoom();
            StateManager::get()->popMenu();
        }
    }
    else if (name == "create_room")
    {
        // Landing action opens the room configuration sub-view first. The host
        // supplies the name; nothing is prefilled on their behalf.
        setView(VIEW_CREATE);
    }
    else if (name == "create_go")
    {
        const std::string room_name = enteredRoomName();
        if (room_name.empty())
        {
            setStatus("Enter a room name before creating.");
            return;
        }
        if (m_room_name != NULL)
            m_room_name->setText(StringUtils::toWString(room_name));
        // Config done -> pick a kart -> create the room.
        chooseKartThen(PENDING_CREATE);
    }
    else if (name == "browse_rooms")
    {
        setView(VIEW_BROWSE);
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "browse_refresh")
    {
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "rooms")
    {
        updateRoomSelection();
    }
    else if (name == "browse_join")
    {
        const int selected = m_rooms != NULL ? m_rooms->getSelectionID() : -1;
        if (selected < 0 || selected >= (int)m_room_joinable.size() ||
            !m_room_joinable[selected])
        {
            setStatus("That room is full or no longer joinable.");
            return;
        }
        std::string code = m_rooms != NULL ? m_rooms->getSelectionInternalName() : std::string();
        if (code.empty() && m_code != NULL)
            code = StringUtils::wideToUtf8(m_code->getText());
        if (code.empty()) { setStatus("Select an open room first."); return; }
        chooseKartThen(PENDING_JOIN, code);
    }
    else if (name == "quick_join")
    {
        chooseKartThen(PENDING_QUICK_JOIN);
    }
    else if (name == "join_code")
    {
        std::string code = m_code != NULL ? StringUtils::wideToUtf8(m_code->getText()) : std::string();
        if (code.empty()) { setStatus("Enter a room code first."); return; }
        chooseKartThen(PENDING_JOIN, code);
    }
    else if (name == "kart_back")
    {
        m_pending = PENDING_NONE;
        setView(m_last_in_room ? VIEW_LOBBY : VIEW_LANDING);
    }
    else if (name == "kart_confirm")
    {
        runPending();
    }
    else if (name == "ready")
    {
        MultiplayerBridge::uiSetReady();
    }
    else if (name == "start")
    {
        MultiplayerBridge::uiStartRace();
    }
    else if (name == "rematch" || name == "results_rematch")
    {
        MultiplayerBridge::uiRematch();
    }
    else if (name == "close_room")
    {
        MultiplayerBridge::uiCloseRoom();
    }
    else if (name == "leave_room" || name == "results_landing")
    {
        MultiplayerBridge::uiLeaveRoom();
        setView(VIEW_LANDING);
        MultiplayerBridge::uiBrowse();
    }
    else if (name == "results_lobby")
    {
        setView(VIEW_LOBBY);
    }
    else if (name == "copy_code")
    {
        MultiplayerBridge::uiCopyCode();
    }
    else if (name == "share_link")
    {
        MultiplayerBridge::uiShareLink();
    }
    else if (name == "change_track")
    {
        std::string track = m_track != NULL && m_track->getValue() < (int)m_track_ids.size()
            ? m_track_ids[m_track->getValue()] : "ravenbridge_mansion";
        MultiplayerBridge::uiSetTrack(track, m_laps != NULL ? m_laps->getValue() : 3);
    }
    else if (name == "track")
    {
        refreshPreview();
    }
    else if (name == "mode")
    {
        const bool lap_trial = m_mode != NULL && m_mode->getValue() == 1;
        if (m_time_target != NULL) m_time_target->setActive(lap_trial);
        if (m_laps != NULL) m_laps->setActive(!lap_trial);
    }
    else if (name == "entry")
    {
        const bool staked = m_entry != NULL && m_entry->getValue() == 1;
        if (m_stake != NULL)
        {
            m_stake->setActive(staked);
            if (staked && m_stake->getValue() == 0) m_stake->setValue(1);
            // Switching back to a free entry must clear the stake too,
            // otherwise the room would still be treated as staked.
            if (!staked) m_stake->setValue(0);
        }
    }
}   // eventCallback

// ---------------------------------------------------------------------------
#ifdef __EMSCRIPTEN__
/** Test/bridge hook: run a button handler without a trusted mouse click. */
extern "C" void EMSCRIPTEN_KEEPALIVE solrallyMpLobbyAction(int action)
{
    static const char* names[] = {
        "create_room", "browse_rooms", "quick_join", "join_code", "create_go",
        "kart_confirm", "ready", "start", "rematch", "close_room", "leave_room",
        "browse_join", "browse_refresh", "back", "change_track", "results_rematch",
        "copy_code", "share_link", "kart_back", "results_lobby", "results_landing"
    };
    if (action < 0 || action >= (int)(sizeof(names) / sizeof(names[0]))) return;
    MultiplayerLobby::getShared()->eventCallback(NULL, names[action], 0);
}   // solrallyMpLobbyAction
#endif
