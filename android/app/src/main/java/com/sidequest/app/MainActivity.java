package com.sidequest.app;

import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebSettings;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // Set by OfflineAwareWebViewClient when the initial page load fails, cleared once we
    // successfully kick off a reload back to the real app URL. Guards reconnectNetworkCallback
    // so it only reloads when we're actually stuck on the local offline fallback page.
    private volatile boolean showingOfflineFallback = false;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback reconnectNetworkCallback;

    // Called by OfflineAwareWebViewClient on the main-frame load failure that put us on the
    // local offline_fallback/offline.html page.
    void onMainFrameLoadFailed() {
        showingOfflineFallback = true;
    }
    // Exposed to the web layer as window.AndroidExit -- used only by the first-run consent
    // screen's Decline path (confirmDeclineConsent() in index.html) to actually leave the app,
    // since there's no Capacitor plugin installed that provides this and a WebView can't close
    // its own host Activity via any web API.
    private class ExitBridge {
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finishAndRemoveTask();
                }
            });
        }
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Must run before super.onCreate() -- that's where BridgeActivity actually builds
        // the Bridge (and therefore finalizes which plugins exist); registering after
        // would be too late for this plugin to ever appear in window.Capacitor.Plugins.
        // Local plugin (not an npm package), so it needs this explicit registration --
        // unlike @capacitor-community/admob etc., which auto-register via `npx cap sync`.
        registerPlugin(NativeAdPlugin.class);
        super.onCreate(savedInstanceState);
        getBridge().getWebView().addJavascriptInterface(new ExitBridge(), "AndroidExit");
        // Swaps in the offline-fallback client (see OfflineAwareWebViewClient) before control
        // returns to the message loop, so it's already installed by the time the initial
        // loadUrl() Bridge just kicked off can fail. Safe to swap post-super.onCreate() for the
        // same reason the addJavascriptInterface call above is: WebView's actual network fetch
        // for that loadUrl() only runs asynchronously on the message loop, never on this frame.
        getBridge().setWebViewClient(new OfflineAwareWebViewClient(getBridge(), this));
        registerReconnectNetworkCallback();
        try {
            String versionName = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            WebSettings settings = getBridge().getWebView().getSettings();
            settings.setUserAgentString(settings.getUserAgentString() + " SideQuestNative/" + versionName);
        } catch (Exception e) {
            // Non-fatal — the web layer just won't find a native version marker.
        }
        try {
            // Confirmed live on-device (Samsung One UI, gesture nav): Capacitor's SystemBars
            // plugin calls WindowInsetsControllerCompat.setAppearanceLightNavigationBars(false)
            // for both status and nav bars — the status bar call is honored (its
            // APPEARANCE_LIGHT_STATUS_BARS bit correctly clears in SystemUI's own log), but the
            // nav bar's APPEARANCE_LIGHT_NAVIGATION_BARS bit stays set regardless — a real,
            // OEM-specific asymmetry, not a config or wiring bug. Falling back to the older,
            // AOSP-deprecated-for-API-35+ direct color API as a second, redundant path — Samsung's
            // SystemUI fork may still honor it even where the modern appearance-flag API is being
            // ignored for the nav bar specifically.
            getWindow().setNavigationBarColor(Color.parseColor("#0D0D10"));
        } catch (Exception e) {
            // Non-fatal — worst case, no change from the SystemBars-only behavior.
        }

        // The web layer is a single-page app with zero browser history (go()/showPage() just
        // toggle CSS classes, never push state), so Capacitor's default back handling —
        // webView.canGoBack() ? goBack() : finish() — always fell through to finish(), exiting
        // the app from any screen. Ask the page's own _handleAndroidBack() whether it closed an
        // overlay or navigated back to Home instead; only background the app if it says there
        // was nothing left to do there.
        //
        // Registered via OnBackPressedDispatcher rather than overriding onBackPressed(): on
        // devices with the predictive-back API active, the system dispatches through
        // Activity.onBackInvoked() to a synthetic default callback that does NOT call an
        // overridden onBackPressed() — confirmed live on-device (logcat showed onBackInvoked
        // firing and the app backgrounding with an open modal still on screen, never reaching
        // this logic). Registering a real OnBackPressedCallback is the path the dispatcher
        // actually invokes on both legacy and predictive-back devices.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                try {
                    getBridge().getWebView().evaluateJavascript(
                        "(function(){try{return !!(window._handleAndroidBack && window._handleAndroidBack());}catch(e){return false;}})();",
                        new ValueCallback<String>() {
                            @Override
                            public void onReceiveValue(String value) {
                                if (!"true".equals(value)) {
                                    moveTaskToBack(true);
                                }
                            }
                        }
                    );
                } catch (Exception e) {
                    moveTaskToBack(true);
                }
            }
        });
    }

    // Watches for a network that Android itself has confirmed actually has working internet
    // (NET_CAPABILITY_VALIDATED, not just an interface being up) and reloads the real app URL
    // once one appears -- but only if we're actually stuck on the offline fallback page, so a
    // callback firing for an unrelated network change (e.g. WiFi/cell handover while the app is
    // loaded normally) is a no-op.
    private void registerReconnectNetworkCallback() {
        connectivityManager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (connectivityManager == null) return;
        NetworkRequest request = new NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
            .build();
        reconnectNetworkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                if (!showingOfflineFallback) return;
                showingOfflineFallback = false;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        getBridge().getWebView().loadUrl(getBridge().getAppUrl());
                    }
                });
            }
        };
        connectivityManager.registerNetworkCallback(request, reconnectNetworkCallback);
    }

    @Override
    public void onDestroy() {
        if (connectivityManager != null && reconnectNetworkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(reconnectNetworkCallback);
            } catch (Exception e) {
                // Already unregistered or torn down unusually -- non-fatal either way.
            }
        }
        super.onDestroy();
    }
}
