package com.nth.notaai;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.Locale;
import java.util.TimeZone;
import javax.net.ssl.HttpsURLConnection;

final class Gateway {
    static final String ROOT = "https://nth-nota-free-ai.bdredenbach.workers.dev/v1/";
    private static final String VISION = "https://nth-nota-vision.bdredenbach.workers.dev/v1/vision";
    private static final String PHOTO_EDIT = VISION + "/edit";

    static String photoEditOverride(String endpoint, String version) {
        return PHOTO_EDIT.equals(endpoint) && !version.isEmpty() ? "nth-nota-vision=\"" + version + "\"" : null;
    }

    JSONObject generateImage(JSONObject input) throws Exception {
        if (!input.optBoolean("editConsent")) throw new IOException("Allow OpenAI image creation first.");
        JSONObject body = new JSONObject().put("question",input.getString("question"))
            .put("consentAccepted",true).put("editConsent",true);
        return post(VISION + "/generate",body.toString().getBytes(StandardCharsets.UTF_8));
    }

    JSONObject vision(JSONObject input, byte[] pixels) throws Exception {
        if (input.optBoolean("edit") && !input.optBoolean("editConsent"))
            throw new IOException("Allow online photo edits before sending this image.");
        JSONObject body = new JSONObject().put("question",input.getString("question")).put("history",input.getJSONArray("history"))
            .put("image",android.util.Base64.encodeToString(pixels,android.util.Base64.NO_WRAP)).put("consentAccepted",true);
        if (input.optBoolean("edit")) body.put("editConsent",input.optBoolean("editConsent"));
        return post(input.optBoolean("edit") ? PHOTO_EDIT : VISION,body.toString().getBytes(StandardCharsets.UTF_8));
    }

    private volatile HttpsURLConnection connection;
    private volatile boolean canceled;

    void cancel() {
        canceled = true;
        HttpsURLConnection current = connection;
        if (current != null) current.disconnect();
    }

    JSONObject request(String encoded) throws Exception {
        JSONObject input = new JSONObject(encoded);
        String route = input.getString("route");
        JSONObject body = new JSONObject().put("consentAccepted", true);
        if ("write".equals(route)) {
            String prompt = input.getString("prompt");
            if (prompt.trim().isEmpty() || prompt.length() > 16000) throw new IOException("Shorten the passage to fit this writing request.");
            body.put("task", "generate").put("prompt", prompt);
        } else if ("chat".equals(route)) {
            String question = input.getString("question");
            String mode = input.getString("mode");
            JSONArray turns = input.getJSONArray("messages");
            if (question.trim().isEmpty() || question.length() > 2000 || turns.length() > 12 || turns.length() % 2 != 0 ||
                !("auto".equals(mode) || "search".equals(mode))) throw new IOException("This question exceeds the conversation limits.");
            if ("panel-v1".equals(input.optString("googleSearchDisplay")))
                body.put("googleSearchDisplay", "panel-v1");
            body.put("question", question).put("mode", mode).put("messages", turns).put("timezone", TimeZone.getDefault().getID());
        } else throw new IOException("Unknown request type.");
        byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > 65536) throw new IOException("Shorten the text and try again.");
        return post(ROOT + route,bytes);
    }

    private JSONObject post(String endpoint,byte[] bytes) throws Exception {
        HttpsURLConnection http = (HttpsURLConnection)new URL(endpoint).openConnection();
        connection = http;
        try {
            if (canceled) throw new IOException("Stopped.");
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setConnectTimeout(12000);
            boolean edit = PHOTO_EDIT.equals(endpoint) || (VISION + "/generate").equals(endpoint);
            http.setReadTimeout(edit ? 205000 : 100000);
            http.setRequestMethod("POST");
            http.setDoOutput(true);
            http.setRequestProperty("Content-Type", "application/json");
            http.setRequestProperty("Accept", "application/json");
            http.setRequestProperty("Origin", "https://appassets.androidplatform.net");
            http.setRequestProperty("User-Agent", "NthNotaAI/" + BuildConfig.VERSION_NAME + " (Android)");
            String override = photoEditOverride(endpoint, BuildConfig.PHOTO_EDIT_WORKER_VERSION);
            if (override != null) http.setRequestProperty("Cloudflare-Workers-Version-Overrides", override);
            http.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = http.getOutputStream()) {
                if (canceled) throw new IOException("Stopped.");
                out.write(bytes);
            }
            int status = http.getResponseCode();
            if (status < 200 || status >= 300) {
                if (edit && status == 404) throw new IOException("Image creation is unavailable on this server.");
                if (edit && status == 422) throw new IOException("The editor could not process that request. Try rephrasing the edit.");
                if (edit && (status == 502 || status == 503 || status == 504)) throw new IOException("OpenAI could not return an image. You can retry this request.");
                if (status == 429) throw new IOException(quotaMessage(http, System.currentTimeMillis()));
                if (status == 503 || status == 502 || status == 504) {
                    throw new IOException("The free AI service is temporarily unavailable. Your question is still here. Tap Retry to try again.");
                }
                if (status == 400 || status == 413) throw new IOException("The service could not accept this request. Shorten it and try again.");
                throw new IOException("The service returned HTTP " + status + ". You can retry this question.");
            }
            try (InputStream in = http.getInputStream()) {
                JSONObject result = new JSONObject(readUtf8(in, edit ? 8 * 1024 * 1024 + 4096 : 262144));
                if (edit && result.optString("image").isEmpty()) throw new IOException("The editor returned no image.");
                if (!edit && result.optString("text").trim().isEmpty()) throw new JSONException("Missing answer");
                return result;
            }
        } finally {
            http.disconnect();
            connection = null;
        }
    }

    static String quotaMessage(HttpsURLConnection http, long now) {
        String prefix = "The free service has reached a usage limit.";
        long retryAt = 0;
        try (InputStream in = http.getErrorStream()) {
            if (in != null) retryAt = new JSONObject(readUtf8(in, 8192)).optLong("retryAt", 0);
        } catch (IOException | JSONException ignored) {
            // Proxies may return an empty body or an HTML error page.
        }
        if (retryAt <= now) {
            String header = http.getHeaderField("Retry-After");
            if (header != null) {
                try {
                    long seconds = Long.parseLong(header.trim());
                    if (seconds >= 0) retryAt = Math.addExact(now, Math.multiplyExact(seconds, 1000L));
                } catch (NumberFormatException | ArithmeticException ignored) {
                    retryAt = http.getHeaderFieldDate("Retry-After", retryAt);
                }
            }
        }
        if (retryAt <= 0) return prefix + " Try again later.";
        if (retryAt <= now) return prefix + " You can retry now.";
        DateTimeFormatter localTime = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM)
                .withLocale(Locale.getDefault()).withZone(ZoneId.systemDefault());
        return prefix + " Try again at " + localTime.format(Instant.ofEpochMilli(retryAt)) + " (local time).";
    }

    static String readUtf8(InputStream in, int limit) throws IOException {
        if (in == null) throw new IOException("This file could not be opened.");
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] block = new byte[4096];
        int count;
        while ((count = in.read(block)) != -1) {
            if (bytes.size() + count > limit) throw new IOException("This text is too large.");
            bytes.write(block, 0, count);
        }
        return bytes.toString("UTF-8");
    }
}
