package com.sidequest.app;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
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

    private static final int HINT_HEIGHT_DP = 40;   // reserved strip below the ad, see ensureHost()
    private static final int HINT_BOUNCE_DP = 7;     // subtle -- not meant to draw the eye, just hint motion

    private NativeAd currentNativeAd;
    private SwipeDismissFrameLayout hostLayout;   // sibling of the WebView in the Activity's content view
    private SwipeDismissFrameLayout hintContainer;   // small "swipe to continue" strip reserved below the ad
    private TextView hintText;
    private ObjectAnimator hintAnimator;
    private ViewGroup rootContent;
    private float density = 1f;

    private void ensureHost() {
        if (hostLayout != null) return;
        Activity activity = getActivity();
        density = activity.getResources().getDisplayMetrics().density;
        // Same pattern @capacitor-community/admob's BannerExecutor uses to find the
        // ViewGroup that actually contains the WebView, so this view can be added as a
        // sibling of it rather than fighting Capacitor's own view hierarchy.
        rootContent = (ViewGroup) ((ViewGroup) activity.findViewById(android.R.id.content)).getChildAt(0);

        // The ad view sits on top of the WebView and would otherwise swallow the swipe
        // gesture the feed's JS side relies on to dismiss it (confirmed on real device
        // testing -- a swipe landing on the ad never reached feedSlide() at all).
        // SwipeDismissFrameLayout surfaces the dismiss as a plugin event instead of
        // trying to pass the raw gesture through to the WebView; index.html's
        // _nativeAdInit() listens for it and treats it exactly like the existing
        // hide-on-next-swipe path. Both the ad itself and the hint strip below it
        // (users may well start the swipe from there) use the same dismiss action.
        SwipeDismissFrameLayout.OnDismissListener onDismiss = () -> {
            hostLayout.setVisibility(View.GONE);
            hideHint();
            notifyListeners("nativeAdSwipedAway", new JSObject());
        };

        hostLayout = new SwipeDismissFrameLayout(activity);
        hostLayout.setOnDismissListener(onDismiss);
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

        // Minimal, subtle affordance -- a small muted label with a gentle bounce, not a
        // banner or anything that competes visually with the ad itself. Its own small
        // swipe-dismiss zone (same listener as the ad) since a user's dismiss swipe may
        // well start here rather than on the ad card above it.
        hintContainer = new SwipeDismissFrameLayout(activity);
        hintContainer.setOnDismissListener(onDismiss);
        hintText = new TextView(activity);
        hintText.setText("↑ החלק להמשך");   // swipe to continue
        hintText.setTextColor(ContextCompat.getColor(activity, R.color.adMuted));
        hintText.setTextSize(12);
        hintText.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams tlp = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT
        );
        hintContainer.addView(hintText, tlp);
        CoordinatorLayout.LayoutParams hlp = new CoordinatorLayout.LayoutParams(
            CoordinatorLayout.LayoutParams.WRAP_CONTENT,
            CoordinatorLayout.LayoutParams.WRAP_CONTENT
        );
        hintContainer.setLayoutParams(hlp);
        hintContainer.setVisibility(View.GONE);
        rootContent.addView(hintContainer);
    }

    private void startHintAnimation() {
        if (hintText == null) return;
        stopHintAnimation();
        hintAnimator = ObjectAnimator.ofFloat(hintText, "translationY", 0f, -HINT_BOUNCE_DP * density, 0f);
        hintAnimator.setDuration(1100);
        hintAnimator.setRepeatCount(ValueAnimator.INFINITE);
        hintAnimator.setInterpolator(new AccelerateDecelerateInterpolator());
        hintAnimator.start();
    }

    private void stopHintAnimation() {
        if (hintAnimator != null) {
            hintAnimator.cancel();
            hintAnimator = null;
        }
        if (hintText != null) hintText.setTranslationY(0f);
    }

    private void hideHint() {
        if (hintContainer != null) hintContainer.setVisibility(View.GONE);
        stopHintAnimation();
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
            // The hint strip is reserved out of the bottom of the passed rect rather than
            // overlaid on the ad card itself -- the card already uses its full height for
            // required/policy assets (media, CTA, etc.), so there's no dead space inside it
            // to put a hint without crowding those.
            int hintPx = (int) (HINT_HEIGHT_DP * density);
            int adHeight = Math.max(0, height - hintPx);

            CoordinatorLayout.LayoutParams lp = (CoordinatorLayout.LayoutParams) hostLayout.getLayoutParams();
            lp.width = width;
            lp.height = adHeight;
            lp.leftMargin = x;
            lp.topMargin = y;
            hostLayout.setLayoutParams(lp);
            hostLayout.setVisibility(View.VISIBLE);
            hostLayout.bringToFront();

            if (hintContainer != null) {
                CoordinatorLayout.LayoutParams hlp = (CoordinatorLayout.LayoutParams) hintContainer.getLayoutParams();
                hlp.width = width;
                hlp.height = hintPx;
                hlp.leftMargin = x;
                hlp.topMargin = y + adHeight;
                hintContainer.setLayoutParams(hlp);
                hintContainer.setVisibility(View.VISIBLE);
                hintContainer.bringToFront();
                startHintAnimation();
            }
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
            hideHint();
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
