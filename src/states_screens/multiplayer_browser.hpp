// Find Game screen: lists open rooms and joins by code or by list selection.

#ifndef HEADER_MULTIPLAYER_BROWSER_HPP
#define HEADER_MULTIPLAYER_BROWSER_HPP

#include "guiengine/screen.hpp"
#include "guiengine/widgets/button_widget.hpp"
#include "guiengine/widgets/label_widget.hpp"
#include "guiengine/widgets/list_widget.hpp"
#include "guiengine/widgets/text_box_widget.hpp"

#include <string>

class MultiplayerBrowser : public GUIEngine::Screen
{
private:
    GUIEngine::TextBoxWidget* m_name;
    GUIEngine::TextBoxWidget* m_code;
    GUIEngine::ListWidget*    m_rooms;
    GUIEngine::LabelWidget*   m_status;
    GUIEngine::ButtonWidget*  m_join;

    void refreshUi();
    void joinCode(const std::string& code);

public:
    MultiplayerBrowser();
    virtual void loadedFromFile() OVERRIDE;
    virtual void init() OVERRIDE;
    virtual void onUpdate(float dt) OVERRIDE;
    virtual void eventCallback(GUIEngine::Widget* widget,
                               const std::string& name,
                               const int playerID) OVERRIDE;
};   // MultiplayerBrowser

#endif
