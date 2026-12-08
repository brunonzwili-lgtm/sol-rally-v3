// Single in-game screen for the whole Arc Rally online flow:
// landing -> browse / create -> kart choice -> lobby -> results.

#ifndef HEADER_MULTIPLAYER_LOBBY_HPP
#define HEADER_MULTIPLAYER_LOBBY_HPP

#include "guiengine/CGUISpriteBank.hpp"
#include "guiengine/screen.hpp"
#include "guiengine/widgets/button_widget.hpp"
#include "guiengine/widgets/check_box_widget.hpp"
#include "guiengine/widgets/dynamic_ribbon_widget.hpp"
#include "guiengine/widgets/icon_button_widget.hpp"
#include "guiengine/widgets/label_widget.hpp"
#include "guiengine/widgets/list_widget.hpp"
#include "guiengine/widgets/spinner_widget.hpp"
#include "guiengine/widgets/text_box_widget.hpp"

#include <SColor.h>
#include <string>
#include <vector>

class MultiplayerLobby : public GUIEngine::Screen
{
public:
    enum View
    {
        VIEW_LANDING,
        VIEW_BROWSE,
        VIEW_CREATE,
        VIEW_KART,
        VIEW_LOBBY,
        VIEW_RESULTS
    };

private:
    enum Pending
    {
        PENDING_NONE,
        PENDING_CREATE,
        PENDING_JOIN,
        PENDING_QUICK_JOIN
    };

    static MultiplayerLobby* s_instance;

    GUIEngine::Widget*             m_views[6];
    GUIEngine::LabelWidget*        m_landing_status;
    GUIEngine::TextBoxWidget*      m_name;
    GUIEngine::TextBoxWidget*      m_code;
    GUIEngine::SpinnerWidget*      m_entry;

    GUIEngine::LabelWidget*        m_browse_status;
    GUIEngine::LabelWidget*        m_browse_detail;
    GUIEngine::ListWidget*         m_rooms;
    irr::gui::STKModifiedSpriteBank* m_room_icons;
    GUIEngine::IconButtonWidget*   m_browse_empty_icon;
    GUIEngine::LabelWidget*        m_browse_empty_title;
    GUIEngine::LabelWidget*        m_browse_empty_hint;
    std::vector<std::string>       m_room_codes;
    std::vector<std::string>       m_room_details;
    std::vector<char>              m_room_joinable;

    GUIEngine::LabelWidget*        m_create_status;
    GUIEngine::TextBoxWidget*      m_room_name;
    GUIEngine::CheckBoxWidget*     m_is_public;
    GUIEngine::CheckBoxWidget*     m_auto_start;
    GUIEngine::SpinnerWidget*      m_track;
    GUIEngine::SpinnerWidget*      m_laps;
    GUIEngine::SpinnerWidget*      m_quality;
    GUIEngine::SpinnerWidget*      m_seats;
    GUIEngine::SpinnerWidget*      m_mode;
    GUIEngine::SpinnerWidget*      m_time_target;
    GUIEngine::SpinnerWidget*      m_stake;
    GUIEngine::IconButtonWidget*   m_track_preview;

    GUIEngine::LabelWidget*        m_kart_status;
    GUIEngine::DynamicRibbonWidget* m_karts;

    GUIEngine::LabelWidget*        m_room_title;
    GUIEngine::LabelWidget*        m_room_status;
    GUIEngine::LabelWidget*        m_countdown;
    GUIEngine::LabelWidget*        m_room_code;
    GUIEngine::LabelWidget*        m_track_info;
    GUIEngine::LabelWidget*        m_host_info;
    GUIEngine::LabelWidget*        m_laps_info;
    GUIEngine::IconButtonWidget*   m_lobby_preview;
    GUIEngine::ListWidget*         m_roster;

    GUIEngine::ListWidget*         m_result_list;

    std::vector<std::string>       m_track_ids;
    std::vector<std::string>       m_kart_ids;
    bool                           m_kart_locks_ready;
    bool                           m_focus_rooms;
    int                            m_last_room_selection;
    View                           m_view;
    Pending                        m_pending;
    std::string                    m_pending_code;
    std::string                    m_last_status;
    bool                           m_last_in_room;
    std::string                    m_last_phase;
    int                            m_create_step;

    static const int TEXT_COLOR_COUNT = 5;
    irr::video::SColor             m_old_text_colors[TEXT_COLOR_COUNT];
    bool                           m_text_colors_overridden;

    void applyWhiteText();
    void restoreTextColors();
    void setView(View view);
    void refreshUi();
    void refreshBrowser();
    void updateRoomSelection();
    void refreshPreview();
    void refreshKartLocks();
    void setStatus(const std::string& text);
    std::string enteredRoomName() const;
    std::string playerName() const;
    std::string identity() const;
    void chooseKartThen(Pending action, const std::string& code = std::string());
    void runPending();

    static const char* qualityId(int index)
    {
        return index == 1 ? "mid" : (index == 2 ? "high" : "low");
    }
    static int seatsValue(int index)
    {
        static const int values[] = {2, 4, 6, 8};
        return values[index >= 0 && index < 4 ? index : 1];
    }

public:
    MultiplayerLobby();

    /** The single shared instance used by the menu and all bridge hooks. */
    static MultiplayerLobby* getShared()
    {
        if (s_instance == NULL) new MultiplayerLobby();
        return s_instance;
    }

    virtual void loadedFromFile() OVERRIDE;
    virtual void beforeAddingWidget() OVERRIDE;
    virtual void init() OVERRIDE;
    virtual void tearDown() OVERRIDE;
    virtual void onUpdate(float dt) OVERRIDE;
    virtual void eventCallback(GUIEngine::Widget* widget,
                               const std::string& name,
                               const int playerID) OVERRIDE;
    virtual std::string makeStatusMessage() const { return "Online Multiplayer"; }

    /** Local verification helper: jump directly to the Active Rooms view. */
    void debugShowBrowse() { setView(VIEW_BROWSE); }

    /** True while a create/join is waiting on the kart choice step. */
    bool hasPending() const { return m_pending != PENDING_NONE; }

    /** Continue a create/join once the kart was chosen (auto/default kart). */
    void proceedAfterKartChoice(const std::string& kart);

    /** Drive the create-room wizard step (0 name, 1 tracks, 2 mode/difficulty). */
    void setCreateStep(int step);
};   // MultiplayerLobby

#endif
