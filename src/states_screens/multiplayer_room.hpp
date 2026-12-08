// In-game room screen for Arc Rally online multiplayer.
//
// The browser owns the WebSocket (see wasm/web/multiplayer.js); this screen
// only calls MultiplayerBridge actions and polls the snapshot JS publishes.
// Keeping the UI here means the landing page stays a pure game launcher.

#ifndef HEADER_MULTIPLAYER_ROOM_HPP
#define HEADER_MULTIPLAYER_ROOM_HPP

#include "guiengine/screen.hpp"
#include "guiengine/widgets/button_widget.hpp"
#include "guiengine/widgets/label_widget.hpp"
#include "guiengine/widgets/list_widget.hpp"
#include "guiengine/widgets/spinner_widget.hpp"
#include "guiengine/widgets/text_box_widget.hpp"

#include <string>

class MultiplayerRoom : public GUIEngine::Screen
{
private:
    GUIEngine::TextBoxWidget* m_name;
    GUIEngine::TextBoxWidget* m_code;
    GUIEngine::SpinnerWidget* m_track;
    GUIEngine::SpinnerWidget* m_laps;
    GUIEngine::SpinnerWidget* m_players;
    GUIEngine::SpinnerWidget* m_quality;
    GUIEngine::ButtonWidget*  m_create;
    GUIEngine::ButtonWidget*  m_join;
    GUIEngine::ButtonWidget*  m_ready;
    GUIEngine::ButtonWidget*  m_start;
    GUIEngine::ButtonWidget*  m_leave;
    GUIEngine::ListWidget*    m_roster;
    GUIEngine::LabelWidget*   m_status;
    static MultiplayerRoom*   s_instance;

    void refreshUi();
    void setStatus(const std::string& text);

    static const char* trackId(int index)
    {
        return index == 1 ? "snow_peak" : "ravenbridge_mansion";
    }
    static const char* qualityId(int index)
    {
        return index == 1 ? "mid" : (index == 2 ? "high" : "low");
    }

public:
    MultiplayerRoom();

    /** One lobby instance is shared by the menu, browser and create screens. */
    static MultiplayerRoom* getShared()
    {
        if (s_instance == NULL) new MultiplayerRoom();
        return s_instance;
    }

    virtual void loadedFromFile() OVERRIDE;
    virtual void beforeAddingWidget() OVERRIDE;
    virtual void init() OVERRIDE;
    virtual void onUpdate(float dt) OVERRIDE;
    virtual void eventCallback(GUIEngine::Widget* widget,
                               const std::string& name,
                               const int playerID) OVERRIDE;
    virtual std::string makeStatusMessage() const { return "Online Multiplayer"; }
};   // MultiplayerRoom

#endif
