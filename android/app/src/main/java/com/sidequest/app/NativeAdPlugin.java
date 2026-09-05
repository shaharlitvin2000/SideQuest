package com.sidequest.app;

import android.app.Activity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.coordinatorlayout.widget.CoordinatorLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdLoader;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.nativead.MediaView;
import com.google.android.gms.ads.nativead.NativeAd;
import com.google.android.gms.ads.nativead.NativeAdView;

// Custom plugin -- @capacitor-community/admob (already used for interstitials, see
// index.html's ADS_IMPLEMENTATION_PLAN.md history) has no Native Ad support at all
// (confirmed by inspecting its dist/ -- no nativead/ directory exists there). The
// underlying Google Mobile Ads SDK classes used below (NativeAd, NativeAdView, AdLoader,
// MediaView) are already present transitively via that plugin's own play-services-ads
// dependency, so this needed no new Gradle dependency -- just this plugin + the layout
// in res/layout/native_ad_view.xml.
//
// Single-ad-slot design: only one native ad is ever loaded/shown at a time (matches how
// index.html's JS side uses this -- one "ad slot" position in the feed at a time, not a
// pool). load() tears down any previous ad first. All view mutations happen on the UI
// thread; PluginMethod calls can arrive off it.
@CapacitorPlugin(name = "NativeAdPlugin")
public class NativeAdPlugin extends Plugin {

    private NativeAd currentNativeAd;
    private SwipeDismissFrameLayout hostLayout;   // sibling of the WebView in the Activity's content view
    private ViewGroup rootContent;

    private void ensureHost() {
        if (hostLayout != null) return;
        Activity activity = getActivity();
        // Same pattern @capacitor-community/admob's BannerExecutor uses to find the
        // ViewGroup that actually contains the WebView, so this view can be added as a
        // sibling of it rather than fighting Capacitor's own view hierarchy.
        rootContent = (ViewGroup) ((ViewGroup) activity.findViewById(android.R.id.content)).getChildAt(0);
        hostLayout = new SwipeDismissFrameLayout(activity);
        // The ad view sits on top of the WebView and would otherwise swallow the
        // swipe gesture the feed's JS side relies on to dismiss it (confirmed on real
        // device testing -- a swipe landing on the ad never reached feedSlide() at
        // all). This surfaces the dismiss as a plugin event instead of trying to pass
        // the raw gesture through to the WebView; index.html's _nativeAdInit() listens
        // for it and treats it exactly like the existing hide-on-next-swipe path.
        hostLayout.setOnDismissListener(() -> {
            hostLayout.setVisibility(View.GONE);
            notifyListeners("nativeAdSwipedAway", new JSObject());
        });
        // rootContent (capacitor_bridge_layout_main.xml's root, confirmed by reading it) is a
        // CoordinatorLayout, not a plain FrameLayout -- addView() with no explicit LayoutParams
        // has the parent generate its default params, which for a CoordinatorLayout parent are
        // CoordinatorLayout.LayoutParams. Crashed live on real hardware the first time this ran
        // (ClassCastException in showAt() trying to cast that back to FrameLayout.LayoutParams)
        // before this explicit construction was added -- matching what
        // @capacitor-community/admob's own BannerExecutor already does for the same reason.
        CoordinatorLayout.LayoutParams lp = new CoordinatorLayout.LayoutParams(
            CoordinatorLayout.LayoutParams.WRAP_CONTENT,
            CoordinatorLayout.LayoutParams.WRAP_CONTENT
        );
        hostLayout.setLayoutParams(lp);
        hostLayout.setVisibility(View.GONE);
        rootContent.addView(hostLayout);
    }

    @PluginMethod
    public void load(final PluginCall call) {
        final String adUnitId = call.getString("adUnitId");
        if (adUnitId == null) {
            call.reject("adUnitId required");
            return;
        }
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            ensureHost();
            destroyCurrentLocked();

            AdLoader adLoader = new AdLoader.Builder(getContext(), adUnitId)
                .forNativeAd(nativeAd -> {
                    // A previous load() (or destroy()) may have already run before this
                    // async callback fires -- getActivity() being gone means the plugin
                    // itself has been torn down (e.g. app backgrounded/destroyed).
                    if (getActivity() == null || hostLayout == null) {
                        nativeAd.destroy();
                        return;
                    }
                    currentNativeAd = nativeAd;
                    NativeAdView adView = (NativeAdView) LayoutInflater.from(getContext())
                        .inflate(R.layout.native_ad_view, hostLayout, false);
                    populateNativeAdView(nativeAd, adView);
                    hostLayout.removeAllViews();
                    hostLayout.addView(adView);
                    notifyListeners("nativeAdLoaded", new JSObject());
                })
                .withAdListener(new AdListener() {
                    @Override
                    public void onAdFailedToLoad(@NonNull LoadAdError error) {
                        JSObject ret = new JSObject();
                        ret.put("code", error.getCode());
                        ret.put("message", error.getMessage());
                        notifyListeners("nativeAdFailedToLoad", ret);
                    }

                    @Override
                    public void onAdClicked() {
                        notifyListeners("nativeAdClicked", new JSObject());
                    }

                    @Override
                    public void onAdImpression() {
                        notifyListeners("nativeAdImpression", new JSObject());
                    }
                })
                .build();

            adLoader.loadAd(new AdRequest.Builder().build());
            call.resolve();
        });
    }

    @PluginMethod
    public void showAt(final PluginCall call) {
        final int x = (int) call.getDouble("x", 0.0).doubleValue();
        final int y = (int) call.getDouble("y", 0.0).doubleValue();
        final int width = (int) call.getDouble("width", 0.0).doubleValue();
        final int height = (int) call.getDouble("height", 0.0).doubleValue();
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (hostLayout == null) {
                call.resolve();
                return;
            }
            CoordinatorLayout.LayoutParams lp = (CoordinatorLayout.LayoutParams) hostLayout.getLayoutParams();
            lp.width = width;
            lp.height = height;
            lp.leftMargin = x;
            lp.topMargin = y;
            hostLayout.setLayoutParams(lp);
            hostLayout.setVisibility(View.VISIBLE);
            hostLayout.bringToFront();
            call.resolve();
        });
    }

    @PluginMethod
    public void hide(final PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (hostLayout != null) hostLayout.setVisibility(View.GONE);
            call.resolve();
        });
    }

    @PluginMethod
    public void destroy(final PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            destroyCurrentLocked();
            call.resolve();
        });
    }

    // Must only be called on the UI thread.
    private void destroyCurrentLocked() {
        if (hostLayout != null) hostLayout.removeAllViews();
        if (currentNativeAd != null) {
            currentNativeAd.destroy();
            currentNativeAd = null;
        }
    }

    // Not every native ad response fills every optional asset (body/icon/advertiser) --
    // each is set GONE when absent rather than left showing empty views.
    private void populateNativeAdView(NativeAd nativeAd, NativeAdView adView) {
        TextView headline = adView.findViewById(R.id.ad_headline);
        headline.setText(nativeAd.getHeadline());
        adView.setHeadlineView(headline);

        TextView body = adView.findViewById(R.id.ad_body);
        if (nativeAd.getBody() != null) {
            body.setText(nativeAd.getBody());
            body.setVisibility(View.VISIBLE);
        } else {
            body.setVisibility(View.GONE);
        }
        adView.setBodyView(body);

        Button cta = adView.findViewById(R.id.ad_cta);
        if (nativeAd.getCallToAction() != null) {
            cta.setText(nativeAd.getCallToAction());
            cta.setVisibility(View.VISIBLE);
        } else {
            cta.setVisibility(View.GONE);
        }
        adView.setCallToActionView(cta);

        ImageView icon = adView.findViewById(R.id.ad_icon);
        if (nativeAd.getIcon() != null) {
            icon.setImageDrawable(nativeAd.getIcon().getDrawable());
            icon.setVisibility(View.VISIBLE);
        } else {
            icon.setVisibility(View.GONE);
        }
        adView.setIconView(icon);

        TextView advertiser = adView.findViewById(R.id.ad_advertiser);
        if (nativeAd.getAdvertiser() != null) {
            advertiser.setText(nativeAd.getAdvertiser());
            advertiser.setVisibility(View.VISIBLE);
        } else {
            advertiser.setVisibility(View.GONE);
        }
        adView.setAdvertiserView(advertiser);

        MediaView mediaView = adView.findViewById(R.id.ad_media);
        adView.setMediaView(mediaView);

        // Mandatory: binds this view as the ad's official container so AdMob's SDK
        // handles click/impression tracking and policy-required overlays itself,
        // rather than this code trying to (and likely getting compliance wrong).
        adView.setNativeAd(nativeAd);
    }
}
