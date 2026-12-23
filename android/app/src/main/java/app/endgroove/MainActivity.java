package app.endgroove;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ClipDrawable;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.List;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Native Android shell for Endgroove (vinyl scanner, liner notes, My Shelf,
 * Social collector network, two-way Discogs sync, and in-app email suggestions).
 *
 * Features:
 * - Runtime CAMERA permission + WebRTC getUserMedia live viewfinder support
 * - Native Camera capture & CSV/Image FileChooser via EndgrooveFileProvider
 * - Chrome Custom Tabs for Google/Apple/Facebook/Discogs OAuth (never blocked by WebView policy)
 * - Native Mail / Spotify / Apple Music / Store / Social link handling
 * - Deep links for shared Endgroove album URLs (/s/*, ?share=*, ?album=*)
 * - Offline fallback to bundled assets/www/index.html when signal drops in a record shop
 */
public class MainActivity extends Activity {

    private static final int REQ_CAMERA_PERMISSION = 1001;
    private static final int REQ_FILE_CHOOSER = 1002;
    private static final String OFFLINE_ASSET_URL = "file:///android_asset/www/index.html";

    private WebView webView;
    private ProgressBar progressBar;
    private LinearLayout offlineOverlay;
    private PermissionRequest pendingWebPermissionRequest;
    private ValueCallback<Uri[]> filePathCallback;
    private Uri pendingCameraPhotoUri;
    private String lastRequestedUrl;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        configureDarkWindow();
        buildUi();
        configureWebView();

        String startUrl = resolveLaunchUrl(getIntent());
        lastRequestedUrl = startUrl;
        webView.loadUrl(startUrl);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String deepUrl = resolveLaunchUrl(intent);
        if (deepUrl != null && !deepUrl.equals(webView.getUrl())) {
            lastRequestedUrl = deepUrl;
            hideOfflineOverlay();
            webView.loadUrl(deepUrl);
        }
    }

    private void configureDarkWindow() {
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        window.setStatusBarColor(0xFF0C0C0F);
        window.setNavigationBarColor(0xFF0C0C0F);
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0C0C0F);

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0C0C0F);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        // Slim warm-amber top loading bar
        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgressDrawable(new ClipDrawable(
                new ColorDrawable(0xFFF59E0B),
                Gravity.START,
                ClipDrawable.HORIZONTAL
        ));
        progressBar.setVisibility(View.GONE);
        int barHeightPx = Math.max(4, (int) (3 * getResources().getDisplayMetrics().density));
        FrameLayout.LayoutParams barLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                barHeightPx,
                Gravity.TOP
        );
        root.addView(progressBar, barLp);

        // Clean offline fallback overlay (e.g. basement record shop with no signal)
        offlineOverlay = buildOfflineOverlay();
        offlineOverlay.setVisibility(View.GONE);
        root.addView(offlineOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        setContentView(root);
    }

    private LinearLayout buildOfflineOverlay() {
        float dp = getResources().getDisplayMetrics().density;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(0xFF0C0C0F);
        int pad = (int) (28 * dp);
        box.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Endgroove");
        title.setTextColor(0xFFF6F0E6);
        title.setTextSize(26);
        title.setTypeface(Typeface.SERIF, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView subtitle = new TextView(this);
        subtitle.setText("No internet connection right now.\nRetry when back online, or open your offline shelf.");
        subtitle.setTextColor(0xFFA1A1AA);
        subtitle.setTextSize(14);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
        );
        subLp.topMargin = (int) (10 * dp);
        subLp.bottomMargin = (int) (24 * dp);
        box.addView(subtitle, subLp);

        Button retryBtn = makePillButton("Retry Connection", 0xFFF59E0B, 0xFF0C0C0F);
        retryBtn.setOnClickListener(v -> {
            hideOfflineOverlay();
            webView.loadUrl(lastRequestedUrl != null ? lastRequestedUrl : BuildConfig.ENDGROOVE_BASE_URL);
        });
        box.addView(retryBtn, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                (int) (46 * dp)
        ));

        Button offlineBtn = makePillButton("Open Offline Shelf", 0xFF27272A, 0xFFF4F4F5);
        offlineBtn.setOnClickListener(v -> {
            hideOfflineOverlay();
            webView.loadUrl(OFFLINE_ASSET_URL);
        });
        LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                (int) (46 * dp)
        );
        offLp.topMargin = (int) (12 * dp);
        box.addView(offlineBtn, offLp);

        return box;
    }

    private Button makePillButton(String label, int bgColor, int textColor) {
        float dp = getResources().getDisplayMetrics().density;
        Button btn = new Button(this);
        btn.setText(label);
        btn.setAllCaps(false);
        btn.setTextColor(textColor);
        btn.setTextSize(14);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(14 * dp);
        btn.setBackground(bg);
        return btn;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("EndgrooveAndroid")) {
            s.setUserAgentString(ua + " EndgrooveAndroid/" + BuildConfig.VERSION_NAME);
        }

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.addJavascriptInterface(new AndroidBridge(), "EndgrooveAndroid");

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                if (url != null && url.startsWith("data:")) {
                    handleDataUrlDownload(url, mimetype);
                } else if (url != null) {
                    openExternalBrowser(url);
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return handleUriRouting(uri);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                progressBar.setVisibility(View.VISIBLE);
                progressBar.setProgress(15);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
                if (url != null && !url.startsWith("about:")) {
                    hideOfflineOverlay();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String failing = request.getUrl() != null ? request.getUrl().toString() : "";
                    if (!failing.startsWith("file:///android_asset/")) {
                        progressBar.setVisibility(View.GONE);
                        showOfflineOverlay();
                    }
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    progressBar.setVisibility(View.GONE);
                } else {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(Math.max(10, newProgress));
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleWebPermissionRequest(request));
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return launchFileChooser(callback, params);
            }
        });
    }

    private String resolveLaunchUrl(Intent intent) {
        if (intent != null && Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            Uri data = intent.getData();
            String scheme = data.getScheme();
            if ("https".equalsIgnoreCase(scheme) && isEndgrooveHost(data.getHost())) {
                return data.toString();
            }
            if ("endgroove".equalsIgnoreCase(scheme)) {
                String path = data.getPath() != null ? data.getPath() : "";
                String query = data.getEncodedQuery() != null ? ("?" + data.getEncodedQuery()) : "";
                String frag = data.getEncodedFragment() != null ? ("#" + data.getEncodedFragment()) : "";
                return BuildConfig.ENDGROOVE_BASE_URL + path + query + frag;
            }
        }
        return BuildConfig.ENDGROOVE_BASE_URL;
    }

    private boolean isEndgrooveHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        return h.equals("endgroove.netlify.app")
                || h.equals("dev--endgroove.netlify.app")
                || h.endsWith("--endgroove.netlify.app");
    }

    private boolean isOAuthUrl(Uri uri) {
        if (uri == null) return false;
        String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
        String path = uri.getPath() != null ? uri.getPath().toLowerCase() : "";
        String query = uri.getQuery() != null ? uri.getQuery().toLowerCase() : "";

        // Google, Apple, Facebook, and Discogs OAuth must run in Chrome Custom Tabs
        if (host.contains("accounts.google.com")
                || host.contains("appleid.apple.com")
                || (host.contains("facebook.com") && path.contains("oauth"))
                || (host.contains("discogs.com") && path.contains("oauth"))) {
            return true;
        }
        if (isEndgrooveHost(host) && path.startsWith("/.netlify/identity/authorize")) {
            return true;
        }
        if (isEndgrooveHost(host)
                && (path.startsWith("/.netlify/functions/auth") || path.startsWith("/.netlify/functions/discogs-oauth"))
                && query.contains("action=start")) {
            return true;
        }
        return false;
    }

    private boolean handleUriRouting(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";

        // Native mailto: (in-app suggestions to emil.rasamat@gmail.com) & tel:
        if ("mailto".equals(scheme) || "tel".equals(scheme)) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                startActivity(intent);
            } catch (ActivityNotFoundException e) {
                Toast.makeText(this, "No email app found on this device.", Toast.LENGTH_SHORT).show();
            }
            return true;
        }

        if ("file".equals(scheme) && uri.toString().startsWith("file:///android_asset/")) {
            return false;
        }

        if (!"http".equals(scheme) && !"https".equals(scheme)) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException ignored) {
            }
            return true;
        }

        if (isOAuthUrl(uri)) {
            openChromeCustomTab(uri);
            return true;
        }

        if (isEndgrooveHost(uri.getHost())) {
            lastRequestedUrl = uri.toString();
            return false;
        }

        // External links (Discogs Marketplace, eBay, Amazon, Spotify, Apple Music, X, FB, GitHub)
        openChromeCustomTab(uri);
        return true;
    }

    private void openChromeCustomTab(Uri uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW, uri);
        // Standard Chrome Custom Tabs extras (no AndroidX browser AAR required)
        Bundle extras = new Bundle();
        extras.putBinder("android.support.customtabs.extra.SESSION", null);
        intent.putExtras(extras);
        intent.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", 0xFF0C0C0F);
        intent.putExtra("android.support.customtabs.extra.TITLE_VISIBILITY", 1);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Unable to open link.", Toast.LENGTH_SHORT).show();
        }
    }

    private void openExternalBrowser(String url) {
        try {
            openChromeCustomTab(Uri.parse(url));
        } catch (Exception ignored) {
        }
    }

    private void handleWebPermissionRequest(PermissionRequest request) {
        List<String> granted = new ArrayList<>();
        boolean needsCamera = false;
        for (String res : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                needsCamera = true;
            } else {
                granted.add(res);
            }
        }
        if (!needsCamera) {
            if (!granted.isEmpty()) {
                request.grant(granted.toArray(new String[0]));
            } else {
                request.deny();
            }
            return;
        }

        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.getResources());
        } else {
            if (pendingWebPermissionRequest != null) {
                pendingWebPermissionRequest.deny();
            }
            pendingWebPermissionRequest = request;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERMISSION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERMISSION && pendingWebPermissionRequest != null) {
            boolean approved = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (approved) {
                pendingWebPermissionRequest.grant(pendingWebPermissionRequest.getResources());
            } else {
                pendingWebPermissionRequest.deny();
                Toast.makeText(this, "Camera permission is needed for live vinyl scanning.", Toast.LENGTH_SHORT).show();
            }
            pendingWebPermissionRequest = null;
        }
    }

    private boolean launchFileChooser(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
        }
        filePathCallback = callback;
        pendingCameraPhotoUri = null;

        boolean wantsImage = false;
        String[] acceptTypes = params != null ? params.getAcceptTypes() : null;
        if (acceptTypes != null) {
            for (String t : acceptTypes) {
                if (t != null && (t.contains("image") || t.isEmpty())) {
                    wantsImage = true;
                }
            }
        }
        if (params != null && params.isCaptureEnabled()) {
            wantsImage = true;
        }

        Intent contentIntent = new Intent(Intent.ACTION_GET_CONTENT);
        contentIntent.addCategory(Intent.CATEGORY_OPENABLE);
        if (acceptTypes != null && acceptTypes.length == 1 && acceptTypes[0] != null && !acceptTypes[0].isEmpty()) {
            String single = acceptTypes[0];
            if (single.contains("csv")) {
                contentIntent.setType("*/*");
                contentIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"text/csv", "text/comma-separated-values", "application/csv", "text/plain"});
            } else {
                contentIntent.setType(single);
            }
        } else {
            contentIntent.setType("*/*");
        }

        List<Intent> extraIntents = new ArrayList<>();
        if (wantsImage) {
            try {
                String filename = "vinyl_" + System.currentTimeMillis() + ".jpg";
                EndgrooveFileProvider.getCacheFile(this, "camera", filename);
                pendingCameraPhotoUri = EndgrooveFileProvider.getUriForCacheFile(this, "camera", filename);
                Intent camIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                camIntent.putExtra(MediaStore.EXTRA_OUTPUT, pendingCameraPhotoUri);
                camIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                extraIntents.add(camIntent);
            } catch (Exception ignored) {
                pendingCameraPhotoUri = null;
            }
        }

        Intent chooser = Intent.createChooser(contentIntent, wantsImage ? "Scan Vinyl or Choose File" : "Choose File");
        if (!extraIntents.isEmpty()) {
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, extraIntents.toArray(new Intent[0]));
        }
        try {
            startActivityForResult(chooser, REQ_FILE_CHOOSER);
            return true;
        } catch (ActivityNotFoundException e) {
            filePathCallback = null;
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK) {
                if (data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                } else if (pendingCameraPhotoUri != null) {
                    results = new Uri[]{pendingCameraPhotoUri};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            pendingCameraPhotoUri = null;
        }
    }

    private void handleDataUrlDownload(String dataUrl, String fallbackMime) {
        try {
            int comma = dataUrl.indexOf(',');
            if (comma <= 0) return;
            String header = dataUrl.substring(5, comma);
            String payload = dataUrl.substring(comma + 1);
            String mime = header.split(";")[0];
            if (mime.isEmpty()) mime = fallbackMime != null ? fallbackMime : "application/octet-stream";
            boolean isBase64 = header.contains(";base64");
            byte[] bytes = isBase64 ? Base64.decode(payload, Base64.DEFAULT) : Uri.decode(payload).getBytes("UTF-8");
            String ext = mime.contains("csv") ? ".csv" : (mime.contains("png") ? ".png" : ".txt");
            shareBytesAsFile("endgroove_export_" + System.currentTimeMillis() + ext, mime, bytes);
        } catch (Exception e) {
            Toast.makeText(this, "Could not prepare file export.", Toast.LENGTH_SHORT).show();
        }
    }

    private void shareBytesAsFile(String filename, String mimeType, byte[] bytes) throws Exception {
        File out = EndgrooveFileProvider.getCacheFile(this, "shared", filename);
        try (FileOutputStream fos = new FileOutputStream(out)) {
            fos.write(bytes);
        }
        Uri uri = EndgrooveFileProvider.getUriForCacheFile(this, "shared", out.getName());
        Intent share = new Intent(Intent.ACTION_SEND);
        share.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
        share.putExtra(Intent.EXTRA_STREAM, uri);
        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(Intent.createChooser(share, "Share or Save from Endgroove"));
    }

    private void showOfflineOverlay() {
        offlineOverlay.setVisibility(View.VISIBLE);
    }

    private void hideOfflineOverlay() {
        offlineOverlay.setVisibility(View.GONE);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }

    /**
     * Native JS bridge exposed as window.EndgrooveAndroid for native Share & CSV/PNG exports.
     */
    public class AndroidBridge {
        @JavascriptInterface
        public String getVersion() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public void share(final String title, final String text, final String url) {
            runOnUiThread(() -> {
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType("text/plain");
                if (title != null && !title.isEmpty()) {
                    shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
                }
                StringBuilder body = new StringBuilder();
                if (text != null && !text.isEmpty()) body.append(text);
                if (url != null && !url.isEmpty()) {
                    if (body.length() > 0) body.append("\n");
                    body.append(url);
                }
                shareIntent.putExtra(Intent.EXTRA_TEXT, body.toString());
                startActivity(Intent.createChooser(shareIntent, "Share via Endgroove"));
            });
        }

        @JavascriptInterface
        public void saveAndShareFile(final String filename, final String mimeType, final String base64Data) {
            runOnUiThread(() -> {
                try {
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                    shareBytesAsFile(filename, mimeType, bytes);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Unable to export file.", Toast.LENGTH_SHORT).show();
                }
            });
        }

        private SecretKey getOrCreateSecretKey() throws Exception {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            String alias = "endgroove_secure_prefs_key";
            if (!ks.containsAlias(alias)) {
                KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                kg.init(new KeyGenParameterSpec.Builder(
                        alias,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build());
                return kg.generateKey();
            }
            return ((KeyStore.SecretKeyEntry) ks.getEntry(alias, null)).getSecretKey();
        }

        @JavascriptInterface
        public void setSecret(final String key, final String value) {
            if (key == null || key.isEmpty()) return;
            try {
                SharedPreferences prefs = getSharedPreferences("endgroove_secure_store", MODE_PRIVATE);
                if (value == null || value.isEmpty()) {
                    prefs.edit().remove(key).apply();
                    return;
                }
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecretKey());
                byte[] iv = cipher.getIV();
                byte[] ct = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
                String payload = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
                prefs.edit().putString(key, payload).apply();
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public String getSecret(final String key) {
            if (key == null || key.isEmpty()) return "";
            try {
                SharedPreferences prefs = getSharedPreferences("endgroove_secure_store", MODE_PRIVATE);
                String payload = prefs.getString(key, "");
                if (payload == null || !payload.contains(":")) return "";
                String[] parts = payload.split(":", 2);
                byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
                byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, getOrCreateSecretKey(), new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(ct), StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void deleteSecret(final String key) {
            if (key == null || key.isEmpty()) return;
            try {
                SharedPreferences prefs = getSharedPreferences("endgroove_secure_store", MODE_PRIVATE);
                prefs.edit().remove(key).apply();
            } catch (Exception ignored) {
            }
        }
    }
}
