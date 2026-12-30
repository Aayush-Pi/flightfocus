package com.flightfocus.app;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final int OBSIDIAN_COLOR = Color.parseColor("#0D0F12");
    private static final String JS_BRIDGE_NAME = "AndroidFullscreen";

    private volatile boolean immersiveMode = false;
    private View contentView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(OBSIDIAN_COLOR));
            applySystemBarColors(window);
            WindowCompat.setDecorFitsSystemWindows(window, false);

            View decorView = window.getDecorView();
            if (decorView != null) {
                WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, decorView);
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
                controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        }

        contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(OBSIDIAN_COLOR);
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (view, windowInsets) -> {
                if (immersiveMode) {
                    view.setPadding(0, 0, 0, 0);
                    return windowInsets;
                }

                int safeMask = WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout();
                Insets insets = windowInsets.getInsets(safeMask);
                view.setPadding(insets.left, insets.top, insets.right, insets.bottom);

                return new WindowInsetsCompat.Builder(windowInsets)
                    .setInsets(safeMask, Insets.NONE)
                    .build();
            });
            ViewCompat.requestApplyInsets(contentView);
        }

        if (this.bridge != null) {
            WebView webView = this.bridge.getWebView();
            if (webView != null) {
                webView.setBackgroundColor(OBSIDIAN_COLOR);
                webView.addJavascriptInterface(new FullscreenBridge(webView), JS_BRIDGE_NAME);
            }
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && immersiveMode) {
            applyImmersiveSystemBars(true);
        }
    }

    @SuppressWarnings("deprecation")
    private void applySystemBarColors(Window window) {
        window.setStatusBarColor(OBSIDIAN_COLOR);
        window.setNavigationBarColor(OBSIDIAN_COLOR);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
    }

    private void applyImmersiveSystemBars(boolean enabled) {
        Window window = getWindow();
        if (window == null) {
            return;
        }
        View decorView = window.getDecorView();
        if (decorView == null) {
            return;
        }
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, decorView);
        controller.setAppearanceLightStatusBars(false);
        controller.setAppearanceLightNavigationBars(false);
        controller.setSystemBarsBehavior(
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        );
        if (enabled) {
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars());
        }
    }

    private final class FullscreenBridge {

        private final WebView webView;

        FullscreenBridge(WebView webView) {
            this.webView = webView;
        }

        @JavascriptInterface
        public void setImmersive(boolean enabled) {
            immersiveMode = enabled;
            runOnUiThread(() -> {
                immersiveMode = enabled;
                applyImmersiveSystemBars(enabled);
                if (contentView != null) {
                    if (enabled) {
                        contentView.setPadding(0, 0, 0, 0);
                    }
                    ViewCompat.requestApplyInsets(contentView);
                }
                webView.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('androidfullscreenchange',{detail:{immersive:"
                        + enabled
                        + "}}));",
                    null
                );
            });
        }

        @JavascriptInterface
        public boolean isImmersive() {
            return immersiveMode;
        }
    }
}
