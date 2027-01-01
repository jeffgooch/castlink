package app.castlink;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Shows the same TV screen as the LG and Samsung apps, for Fire TV, Google TV and Android TV. */
public class MainActivity extends Activity {
    private WebView web;
    private boolean installing, fetching;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        updateFile().delete();      // left over from the last update
        open();
    }

    private void open() {
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 20, 36));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                       // remembers the pairing and last links
        s.setMediaPlaybackRequiresUserGesture(false);       // links play without pressing anything
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(true);
        // Only the app's own page is ever loaded, and its backup player fetches streams from any site.
        s.setAllowUniversalAccessFromFileURLs(true);
        web.addJavascriptInterface(new Bridge(), "CastLinkAndroid");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return true;        // this screen never leaves the app's own page
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                v.destroy();        // small sticks can run out of memory: start again, do not crash
                open();
                return true;
            }
        });
        setContentView(web);
        hideBars();
        web.loadUrl("file:///android_asset/index.html");
        web.requestFocus();
    }

    private void hideBars() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    /** Buttons the page would not get by itself, as the codes it knows from other TVs. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code;
        switch (e.getKeyCode()) {
            case KeyEvent.KEYCODE_BACK: code = 461; break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: code = 10252; break;
            case KeyEvent.KEYCODE_MEDIA_PLAY: code = 415; break;
            case KeyEvent.KEYCODE_MEDIA_PAUSE: code = 19; break;
            case KeyEvent.KEYCODE_MEDIA_STOP: code = 413; break;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: code = 417; break;
            case KeyEvent.KEYCODE_MEDIA_REWIND: code = 412; break;
            default: return super.dispatchKeyEvent(e);
        }
        if (e.getAction() == KeyEvent.ACTION_DOWN) {
            web.evaluateJavascript("(function(){var e=document.createEvent('Event');e.initEvent('keydown',true,true);"
                    + "e.keyCode=" + code + ";document.dispatchEvent(e);})()", null);
        }
        return true;
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        hideBars();
        if (installing) {           // back from the installer and still the old version
            installing = false;
            updateFile().delete();  // trying again downloads it again
            tell("back", 0);
        }
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    // ---- updates ----
    /** Android 5 and 6 can only install a file that every app may read. */
    private File updateFile() {
        File shared = Build.VERSION.SDK_INT < 24 ? getExternalCacheDir() : null;
        return shared != null ? new File(shared, "CastLink.apk") : UpdateProvider.file(this);
    }

    private int version(PackageInfo p) {
        return p == null || !getPackageName().equals(p.packageName) ? 0 : p.versionCode;
    }

    private int ownVersion() {
        try {
            return version(getPackageManager().getPackageInfo(getPackageName(), 0));
        } catch (Exception e) {
            return Integer.MAX_VALUE;       // cannot tell: never offer an update
        }
    }

    /** Tells the page how the update is going. */
    private void tell(final String state, final int percent) {
        runOnUiThread(new Runnable() {
            public void run() {
                if (!isDestroyed()) web.evaluateJavascript("window.castlinkUpdate&&castlinkUpdate('" + state + "'," + percent + ")", null);
            }
        });
    }

    /** The website this app was built for. Read from the app itself, never taken from the page. */
    private URL address() throws Exception {
        byte[] all = new byte[4096];
        int n, size = 0;
        try (InputStream in = getAssets().open("config.js")) {
            while (size < all.length && (n = in.read(all, size, all.length - size)) > 0) size += n;
        }
        String config = new String(all, 0, size, "UTF-8");
        URL url = new URL(new JSONObject(config.substring(config.indexOf('{'))).getString("site") + "/android");
        if (!"https".equals(url.getProtocol())) throw new IOException("not https");
        return url;
    }

    private void fetch() throws Exception {
        URL url = address();
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        c.setConnectTimeout(60000);         // a free website can take a minute to wake up
        c.setReadTimeout(60000);
        c.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (c.getResponseCode() != 200) throw new IOException("answer " + c.getResponseCode());
            int size = c.getContentLength(), got = 0, shown = -1, n;
            byte[] part = new byte[16384];
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(updateFile())) {
                while ((n = in.read(part)) > 0) {
                    out.write(part, 0, n);
                    got += n;
                    int percent = size > 0 ? (int) (got * 100L / size) : 0;
                    if (percent != shown) tell("loading", shown = percent);
                }
            }
            if (size > 0 && got != size) throw new IOException("cut short");
        } finally {
            c.disconnect();
        }
        // The installer itself refuses anything not signed with CastLink's own key.
        if (version(getPackageManager().getPackageArchiveInfo(updateFile().getPath(), 0)) <= ownVersion())
            throw new IOException("not a newer CastLink");
    }

    private class Bridge {
        @JavascriptInterface
        public int version() {
            return ownVersion();
        }

        /** Whether the TV lets CastLink open the installer. Older versions ask at the time. */
        @JavascriptInterface
        public boolean mayInstall() {
            return Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls();
        }

        @JavascriptInterface
        public void download() {
            synchronized (MainActivity.this) {
                if (fetching) return;
                fetching = true;
            }
            new Thread(new Runnable() {
                public void run() {
                    String how = "ready";
                    try {
                        fetch();
                    } catch (Exception e) {
                        updateFile().delete();
                        how = "failed";
                    }
                    synchronized (MainActivity.this) { fetching = false; }
                    tell(how, 0);
                }
            }).start();
        }

        @JavascriptInterface
        public void install() {
            runOnUiThread(new Runnable() {
                public void run() {
                    Uri file = Build.VERSION.SDK_INT < 24 ? Uri.fromFile(updateFile()) : UpdateProvider.LINK;
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(file, UpdateProvider.TYPE)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                        installing = true;
                    } catch (Exception e) {
                        tell("failed", 0);
                    }
                }
            });
        }

        @JavascriptInterface
        public String name() {
            return "Amazon".equalsIgnoreCase(Build.MANUFACTURER) ? "Fire TV" : Build.MODEL;
        }

        @JavascriptInterface
        public void exit() {
            runOnUiThread(new Runnable() { public void run() { finish(); } });
        }

        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(new Runnable() {
                public void run() {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }
    }
}
