package cn.siliconnomad.pfc;

import android.content.Context;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Minimal Hub HTTP client using only Android platform APIs. */
final class ApiClient {
    static final class ApiException extends Exception {
        final int status;
        final String code;

        ApiException(int status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code == null ? "" : code;
        }
    }

    private ApiClient() {}

    /** Maps platform networking exceptions to short user-facing Chinese messages. */
    static String friendlyMessage(Throwable e) {
        if (e == null) return "请求失败";
        if (e instanceof java.net.UnknownHostException) return "网络不可用，无法连接 Hub";
        if (e instanceof java.net.SocketTimeoutException) return "连接超时，请检查网络";
        if (e instanceof javax.net.ssl.SSLException) return "安全连接失败，请检查网络或证书";
        if (e instanceof java.net.ConnectException) return "无法连接 Hub，请检查网络";
        if (e instanceof java.io.IOException) return "网络请求失败，请稍后重试";
        String message = e.getMessage();
        return message == null || message.trim().isEmpty() ? "请求失败" : message;
    }

    static JSONObject get(Context ctx, String path) throws Exception {
        return requestForBase(ctx, AppConfig.hubUrl(ctx), "GET", path, null, AppConfig.token(ctx), 12000, 16000);
    }

    static JSONObject get(Context ctx, String path, int timeoutMs) throws Exception {
        return requestForBase(ctx, AppConfig.hubUrl(ctx), "GET", path, null, AppConfig.token(ctx), timeoutMs, timeoutMs);
    }

    static JSONObject post(Context ctx, String path, JSONObject body) throws Exception {
        return requestForBase(ctx, AppConfig.hubUrl(ctx), "POST", path, body, AppConfig.token(ctx), 12000, 16000);
    }

    static JSONObject pair(Context ctx, String baseUrl, String code, String deviceName) throws Exception {
        JSONObject body = new JSONObject();
        body.put("code", code);
        body.put("device_name", deviceName);
        body.put("source", "android");
        return requestForBase(ctx, AppConfig.normalizeHubUrl(baseUrl), "POST", "/api/v1/pair/redeem", body, "", 12000, 16000);
    }

    private static JSONObject requestForBase(Context ctx, String baseUrl, String method, String path,
                                             JSONObject body, String token) throws Exception {
        return requestForBase(ctx, baseUrl, method, path, body, token, 12000, 16000);
    }

    private static JSONObject requestForBase(Context ctx, String baseUrl, String method, String path,
                                             JSONObject body, String token, int connectMs, int readMs) throws Exception {
        String url = AppConfig.normalizeHubUrl(baseUrl) + (path.startsWith("/") ? path : "/" + path);
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(connectMs);
        conn.setReadTimeout(readMs);
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("User-Agent", "PFC-Android/0.2.0");
        if (token != null && !token.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + token);
        }
        try {
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = conn.getResponseCode();
            InputStream stream = status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream();
            String text = readAll(stream);
            JSONObject parsed = new JSONObject();
            if (text != null && !text.isEmpty()) {
                try {
                    parsed = new JSONObject(text);
                } catch (Exception ignored) {
                    parsed.put("raw", text);
                }
            }
            if (status < 200 || status >= 300) {
                String message = "请求失败 (" + status + ")";
                String code = "";
                JSONObject err = parsed.optJSONObject("error");
                if (err != null) {
                    message = err.optString("message", message);
                    code = err.optString("code", "");
                }
                throw new ApiException(status, code, message);
            }
            return parsed;
        } finally {
            conn.disconnect();
        }
    }

    private static String readAll(InputStream input) throws Exception {
        if (input == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = input.read(buf)) != -1) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }
}