package com.nth.notaai;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.text.TextUtils;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Displays one Google-grounded response independently of the app's privileged WebView. */
final class GoogleSearchPanel {
    private GoogleSearchPanel() {}

    static void show(Activity activity, JSONObject result) throws JSONException {
        String answer = result.getString("text");
        String suggestions = result.getString("suggestions");
        JSONArray links = result.getJSONArray("links");
        if (answer.isEmpty() || answer.length() > 24000 || suggestions.isEmpty() || suggestions.length() > 48000
                || links.length() == 0 || links.length() > 32) throw new JSONException("Invalid search result");
        StringBuilder html = new StringBuilder("<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width, initial-scale=1'>"
                + "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; base-uri 'none'; "
                + "style-src 'unsafe-inline'; img-src data: https://www.gstatic.com https://*.gstatic.com; "
                + "form-action 'none'; frame-src 'none'\">"
                + "<style>body{font:1rem/1.55 sans-serif;margin:16px}article{white-space:pre-wrap;overflow-wrap:anywhere}"
                + "a{overflow-wrap:anywhere}li{margin-bottom:.45em}</style></head><body><article>");
        html.append(TextUtils.htmlEncode(answer)).append("</article><ul>");
        for (int i = 0; i < links.length(); i++) {
            JSONObject link = links.getJSONObject(i);
            String url = link.getString("url");
            if (!publicLink(Uri.parse(url))) throw new JSONException("Invalid source link");
            html.append("<li><a href=\"").append(TextUtils.htmlEncode(url)).append("\">")
                    .append(TextUtils.htmlEncode(link.getString("title"))).append("</a></li>");
        }
        html.append("</ul>").append(suggestions).append("</body></html>");
        WebView panel = new WebView(activity);
        WebSettings settings = panel.getSettings();
        settings.setJavaScriptEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setDomStorageEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Suggestions and source links open directly in the user's browser after a tap.
        panel.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (request.isForMainFrame() && request.hasGesture() && publicLink(uri)) {
                    try { activity.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)); }
                    catch (ActivityNotFoundException ignored) {}
                }
                return true;
            }
        });
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle("Gemini · Google Search")
                .setView(panel).setPositiveButton("Done", null).create();
        dialog.setOnDismissListener(ignored -> {
            if (panel.getParent() instanceof android.view.ViewGroup)
                ((android.view.ViewGroup)panel.getParent()).removeView(panel);
            panel.destroy();
        });
        dialog.show();
        panel.loadDataWithBaseURL("https://nota.invalid/", html.toString(), "text/html", "UTF-8", null);
    }

    private static boolean publicLink(Uri uri) {
        String host = uri.getHost();
        return "https".equals(uri.getScheme()) && host != null && host.contains(".") && uri.getUserInfo() == null
                && (uri.getPort() == -1 || uri.getPort() == 443);
    }
}
