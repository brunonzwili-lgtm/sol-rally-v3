package org.supertuxkart.stk_dbg;

import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Optional native hook for Solana Seeker inside a same-origin game WebView.
 *
 * Web builds use wasm/web/seeker.js (Wallet Standard / Seeker Connect) and do
 * not need this class. Native builds can attach it with
 * SuperTuxKartActivity.attachSeekerBridge(view), then answer
 * onConnectRequested() with the Kotlin Seeker Connect or Mobile Wallet Adapter
 * client. Call setWalletAddress(address) on success; the JS side receives the
 * result through window.solrallySeekerResult(...).
 *
 * Attach only to a WebView whose content you control - addJavascriptInterface
 * must never be exposed to arbitrary web content.
 */
public final class SolrallySeekerBridge
{
    public static final String JS_NAME = "SolrallySeekerBridge";

    private final WebView m_web_view;
    private String m_wallet_address = "";

    public SolrallySeekerBridge(WebView web_view)
    {
        m_web_view = web_view;
    }

    /** Called by the JS hook to restore a previously approved address. */
    @JavascriptInterface
    public String getWalletAddress()
    {
        return m_wallet_address;
    }

    /** Called by the JS hook when the player taps "Connect Seeker". */
    @JavascriptInterface
    public void requestConnect()
    {
        onConnectRequested();
    }

    /** Override or call from a native Seeker Connect callback on success. */
    public void setWalletAddress(String address)
    {
        m_wallet_address = address == null ? "" : address;
        publish("");
    }

    /** Call from a native Seeker Connect callback on failure. */
    public void fail(String message)
    {
        publish(message == null ? "Seeker connect failed" : message);
    }

    /**
     * Default implementation for builds without the native SDK. A native
     * integration should override this to launch the Seeker Connect flow.
     */
    public void onConnectRequested()
    {
        fail("Seeker Connect is not wired in this native build");
    }

    private void publish(final String error)
    {
        if (m_web_view == null)
            return;

        JSONObject payload = new JSONObject();
        try
        {
            if (error.isEmpty())
                payload.put("address", m_wallet_address);
            else
                payload.put("error", error);
        }
        catch (JSONException ignored)
        {
            return;
        }

        final String script = "window.solrallySeekerResult && window.solrallySeekerResult("
            + payload.toString() + ")";
        m_web_view.post(new Runnable()
        {
            @Override
            public void run()
            {
                m_web_view.evaluateJavascript(script, null);
            }
        });
    }
}
