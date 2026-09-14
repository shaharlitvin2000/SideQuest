package com.sidequest.app;

import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

// Extends Capacitor's own client (not a bare WebViewClient) so every existing behavior --
// local server interception, external-link handling, plugin listener callbacks, etc. -- is
// preserved. Only main-frame load failures get extra handling: this is a single-page app with
// no in-app navigations after the initial load (see MainActivity's back-handling comment), so
// a main-frame error here only ever means the cold-start page load itself failed.
public class OfflineAwareWebViewClient extends BridgeWebViewClient {
    static final String OFFLINE_URL = "file:///android_asset/offline_fallback/offline.html";

    private final MainActivity activity;

    public OfflineAwareWebViewClient(Bridge bridge, MainActivity activity) {
        super(bridge);
        this.activity = activity;
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        super.onReceivedError(view, request, error);
        if (request.isForMainFrame()) {
            activity.onMainFrameLoadFailed();
            view.loadUrl(OFFLINE_URL);
        }
    }
}
