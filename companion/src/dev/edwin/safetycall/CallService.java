package dev.edwin.safetycall;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * 常驻前台服务 + 本机 127.0.0.1:17890 的鉴权 HTTP 接口。
 * 只对带正确 X-Token 的本机请求开放；不监听外网。
 */
public class CallService extends Service {
    private static final String GUARD_CHANNEL = "safety_guard";
    public static volatile boolean running = false;
    public static volatile String lastError = "";

    private ServerSocket server;
    private Thread worker;

    public static boolean isRunning() { return running; }

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(1, buildNotification());
        if (!running) startServer();
        try {
            long deadline = PlanStore.planDeadline(this);
            if (deadline > 0) PlanStore.scheduleAlarm(this, deadline);
        } catch (Exception ignored) {}
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        try { if (server != null) server.close(); } catch (Exception ignored) {}
        server = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(GUARD_CHANNEL, "安全直拨服务", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, GUARD_CHANNEL)
                : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle("安全直拨运行中")
                .setContentText("超时会按设定自动拨打紧急联系人")
                .setOngoing(true);
        return b.build();
    }

    private void startServer() {
        running = true;
        worker = new Thread(() -> {
            try {
                server = new ServerSocket(PlanStore.PORT, 8, InetAddress.getByName("127.0.0.1"));
                server.setSoTimeout(1000);
                while (running) {
                    try {
                        Socket s = server.accept();
                        handle(s);
                    } catch (SocketTimeoutException ignored) {
                    } catch (Exception e) {
                        if (!running) break;
                    }
                }
            } catch (Exception e) {
                running = false;
                lastError = String.valueOf(e.getMessage() == null ? e.toString() : e.getMessage());
            }
        }, "safety-http");
        worker.setDaemon(true);
        worker.start();
    }

    private void handle(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(5000);
            InputStream in = s.getInputStream();
            OutputStream out = s.getOutputStream();
            String requestLine = readLine(in);
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String path = parts[1];
            Map<String, String> headers = new HashMap<>();
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int i = line.indexOf(':');
                if (i > 0) {
                    headers.put(line.substring(0, i).trim().toLowerCase(Locale.ROOT), line.substring(i + 1).trim());
                }
            }
            int len = 0;
            try { len = Integer.parseInt(headers.getOrDefault("content-length", "0")); } catch (Exception ignored) {}
            if (len < 0 || len > 65536) {
                send(out, 413, "{\"ok\":false,\"error\":\"too_large\"}");
                return;
            }
            byte[] body = new byte[len];
            int off = 0;
            while (off < len) {
                int n = in.read(body, off, len - off);
                if (n < 0) break;
                off += n;
            }
            String bodyText = new String(body, 0, off, StandardCharsets.UTF_8);

            String token = headers.getOrDefault("x-token", "");
            String expected = PlanStore.token(this);
            if (!MessageDigest.isEqual(token.getBytes(StandardCharsets.UTF_8), expected.getBytes(StandardCharsets.UTF_8))) {
                send(out, 401, "{\"ok\":false,\"error\":\"auth\"}");
                return;
            }

            if (path.equals("/status")) {
                send(out, 200, statusJson().toString());
            } else if (path.equals("/call") && method.equals("POST")) {
                JSONObject o = new JSONObject(bodyText);
                String number = CallExecutor.normalize(o.optString("number", ""));
                String mode = o.optString("mode", "call");
                if (number.isEmpty()) {
                    send(out, 200, "{\"ok\":false,\"error\":\"bad_number\"}");
                    return;
                }
                if ("call".equals(mode) && !canCall()) {
                    send(out, 200, "{\"ok\":false,\"error\":\"no_call_permission\"}");
                    return;
                }
                String used = CallExecutor.place(this, number, mode);
                JSONObject r = new JSONObject();
                r.put("ok", !"failed".equals(used));
                r.put("mode", used);
                r.put("number", number);
                send(out, 200, r.toString());
            } else if (path.equals("/arm") && method.equals("POST")) {
                JSONObject o = new JSONObject(bodyText);
                String number = CallExecutor.normalize(o.optString("number", ""));
                String mode = o.optString("mode", "call");
                long deadlineMs = o.optLong("deadlineMs", 0L);
                long now = System.currentTimeMillis();
                JSONObject r = new JSONObject();
                if (number.isEmpty()) {
                    r.put("ok", false).put("error", "bad_number");
                } else if (deadlineMs <= now) {
                    r.put("ok", false).put("error", "past");
                } else if (deadlineMs - now > 40L * 24 * 3600 * 1000) {
                    r.put("ok", false).put("error", "too_far");
                } else if ("call".equals(mode) && CallExecutor.isEmergency(number)) {
                    r.put("ok", false).put("error", "emergency_requires_dial");
                } else if ("call".equals(mode) && !canCall()) {
                    r.put("ok", false).put("error", "no_call_permission");
                } else {
                    PlanStore.savePlan(this, number, mode, deadlineMs);
                    boolean exact = PlanStore.scheduleAlarm(this, deadlineMs);
                    r.put("ok", true).put("exact", exact).put("deadlineMs", deadlineMs);
                }
                send(out, 200, r.toString());
            } else if (path.equals("/cancel") && method.equals("POST")) {
                PlanStore.clearPlan(this);
                PlanStore.cancelAlarm(this);
                send(out, 200, "{\"ok\":true}");
            } else {
                send(out, 404, "{\"ok\":false,\"error\":\"not_found\"}");
            }
        } catch (Exception ignored) {}
    }

    private boolean canCall() {
        return checkSelfPermission(Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED;
    }

    private JSONObject statusJson() {
        JSONObject r = new JSONObject();
        try {
            r.put("ok", true);
            r.put("version", 1);
            r.put("port", PlanStore.PORT);
            r.put("callPermission", canCall());
            r.put("overlay", Settings.canDrawOverlays(this));
            r.put("exactAlarm", PlanStore.canExact(this));
            r.put("notifications", Build.VERSION.SDK_INT < 33
                    || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED);
            long deadline = PlanStore.planDeadline(this);
            if (deadline > 0) {
                JSONObject p = new JSONObject();
                p.put("number", PlanStore.planNumber(this));
                p.put("mode", PlanStore.planMode(this));
                p.put("deadlineMs", deadline);
                r.put("plan", p);
            } else {
                r.put("plan", JSONObject.NULL);
            }
        } catch (Exception ignored) {}
        return r;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c == '\r') continue;
            buf.write(c);
            if (buf.size() > 16384) break;
        }
        if (c == -1 && buf.size() == 0) return null;
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void send(OutputStream out, int code, String json) {
        try {
            byte[] b = json.getBytes(StandardCharsets.UTF_8);
            String status = code == 200 ? "OK" : code == 400 ? "Bad Request"
                    : code == 401 ? "Unauthorized" : code == 404 ? "Not Found"
                    : code == 413 ? "Payload Too Large" : "Error";
            String head = "HTTP/1.1 " + code + " " + status + "\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Content-Length: " + b.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            out.write(head.getBytes(StandardCharsets.UTF_8));
            out.write(b);
            out.flush();
        } catch (Exception ignored) {}
    }
}
