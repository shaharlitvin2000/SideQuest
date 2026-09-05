package com.sidequest.app;

import android.content.Context;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.widget.FrameLayout;

// The native ad's host container. A plain tap must still reach the ad's own child
// views untouched -- AdMob's own click/impression tracking on the CTA button /
// AdChoicesView / etc. depends on it -- but a genuine vertical drag needs to be
// caught here instead, since the ad view sits on top of the WebView and would
// otherwise swallow the swipe gesture the feed relies on to dismiss it. Standard
// parent-intercept-past-touch-slop pattern (the same idea ViewPager/RecyclerView use
// to resolve scroll-vs-click), not a custom hack.
class SwipeDismissFrameLayout extends FrameLayout {
    interface OnDismissListener {
        void onSwipeDismiss();
    }

    private static final int DISMISS_DP = 80;
    private final int touchSlop;
    private final int dismissThreshold;
    private float downX, downY;
    private boolean dragging;
    private OnDismissListener listener;

    SwipeDismissFrameLayout(Context ctx) {
        super(ctx);
        touchSlop = ViewConfiguration.get(ctx).getScaledTouchSlop();
        dismissThreshold = (int) (DISMISS_DP * ctx.getResources().getDisplayMetrics().density);
    }

    void setOnDismissListener(OnDismissListener l) {
        listener = l;
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent ev) {
        switch (ev.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                downX = ev.getRawX();
                downY = ev.getRawY();
                dragging = false;
                break;
            case MotionEvent.ACTION_MOVE:
                float dx = ev.getRawX() - downX;
                float dy = ev.getRawY() - downY;
                if (Math.abs(dy) > touchSlop && Math.abs(dy) > Math.abs(dx)) {
                    dragging = true;
                    return true;   // steal the stream from here on -- this is a swipe, not a tap
                }
                break;
        }
        return false;
    }

    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        if (!dragging) return false;
        int action = ev.getActionMasked();
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            float dy = ev.getRawY() - downY;
            dragging = false;
            if (Math.abs(dy) > dismissThreshold && listener != null) listener.onSwipeDismiss();
        }
        return true;
    }
}
