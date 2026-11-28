// Create Room screen: host picks track / laps / seats / texture pack, then
// Create hands off to the race lobby once the Worker assigns a code.

#ifndef HEADER_MULTIPLAYER_CREATE_HPP
#define HEADER_MULTIPLAYER_CREATE_HPP

#include "guiengine/screen.hpp"
#include "guiengine/widgets/button_widget.hpp"
#include "guiengine/widgets/label_widget.hpp"
#include "guiengine/widgets/spinner_widget.hpp"
#include "guiengine/widgets/text_box_widget.hpp"

#include <string>

class MultiplayerCreate : public GUIEngine::Screen
{
private:
    GUIEngine::TextBoxWidget* m_name;
    GUIEngine::SpinnerWidget* m_track;
    GUIEngine::SpinnerWidget* m_laps;
    GUIEngine::SpinnerWidget* m_quality;
    GUIEngine::SpinnerWidget* m_players;
    GUIEngine::LabelWidget*   m_status;
    bool                      m_waiting;
    static MultiplayerCreate* s_instance;

    static const char* trackId(int index)
    {
        return index == 1 ? "snow_peak" : "ravenbridge_mansion";
    }
    static const char* qualityId(int index)
    {
        return index == 1 ? "mid" : (index == 2 ? "high" : "low");
    }

public:
    MultiplayerCreate();

    static MultiplayerCreate* getShared()
    {
        if (s_instance == NULL) new MultiplayerCreate();
        return s_instance;
    }

    virtual void loadedFromFile() OVERRIDE;
    virtual void init() OVERRIDE;
    virtual void onUpdate(float dt) OVERRIDE;
    virtual void eventCallback(GUIEngine::Widget* widget,
                               const std::string& name,
                               const int playerID) OVERRIDE;
};   // MultiplayerCreate

#endif
