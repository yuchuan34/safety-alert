package dev.edwin.safetycall;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.telecom.PhoneAccount;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.util.List;

/** 配置页：授权、令牌、开关服务、测试。 */
public class MainActivity extends Activity {
    private static final int REQ_PERMS = 7001;
    private TextView statusView;
    private TextView tokenView;
    private LinearLayout simView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        PlanStore.token(this);
        createAlertChannel();
        buildUi();
        ensureService();
    }

    /** 打开 App 就把前台服务拉起来，免得用户忘了点“启动守护服务”。 */
    private void ensureService() {
        try {
            Intent i = new Intent(this, CallService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) {}
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private int dp(int n) {
        return (int) (n * getResources().getDisplayMetrics().density + 0.5f);
    }

    private TextView label(String s, int size, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(8);
        t.setLayoutParams(lp);
        return t;
    }

    private Button button(String text, View.OnClickListener listener) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(6);
        b.setLayoutParams(lp);
        return b;
    }

    private void buildUi() {
        ScrollView sv = new ScrollView(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(20), dp(20), dp(36));
        sv.addView(root);

        root.addView(label("安全直拨 · 伴侣执行端", 22, true));
        root.addView(label("给 DSH 的『安全警报』用。到点超时后，它替你自动拨打紧急联系人；110/120 这类紧急号码受系统限制，只能打开拨号盘。", 14, false));

        statusView = label("", 14, false);
        root.addView(statusView);

        root.addView(button("① 授予拨号与电话状态权限（必须）", v -> {
            if (Build.VERSION.SDK_INT >= 23) {
                requestPermissions(new String[]{
                        Manifest.permission.CALL_PHONE,
                        Manifest.permission.READ_PHONE_STATE,
                }, REQ_PERMS);
            }
        }));
        root.addView(button("② 允许悬浮窗 / 后台弹出（必须）", v -> openOverlaySettings()));
        root.addView(button("③ 忽略电池优化", v -> openBatterySettings()));
        root.addView(button("④ 允许精确闹钟（Android 12+，推荐）", v -> openExactAlarmSettings()));
        root.addView(button("⑤ 小米自启动 / 省电设置", v -> openMiuiAutostart()));
        root.addView(button("授予通知权限（Android 13+，推荐）", v -> requestNotificationPermission()));

        root.addView(label("拨号 SIM（双卡选哪张打）", 16, true));
        simView = new LinearLayout(this);
        simView.setOrientation(LinearLayout.VERTICAL);
        root.addView(simView);
        root.addView(button("刷新 SIM 列表", v -> refreshSims()));

        root.addView(button("启动守护服务", v -> startGuard()));
        root.addView(button("停止守护服务", v -> {
            stopService(new Intent(this, CallService.class));
            Toast.makeText(this, "已停止", Toast.LENGTH_SHORT).show();
            refresh();
        }));

        tokenView = label("", 14, false);
        tokenView.setTextIsSelectable(true);
        root.addView(tokenView);
        root.addView(label("端口：" + PlanStore.PORT + "（只监听 127.0.0.1）", 14, false));
        root.addView(button("复制配对令牌", v -> copyToken()));
        root.addView(button("重置配对令牌（重置后要回 DSH 里重新填）", v -> resetToken()));

        root.addView(label("测试直拨（你自己点才会拨）", 16, true));
        EditText number = new EditText(this);
        number.setText("10086");
        number.setInputType(InputType.TYPE_CLASS_PHONE);
        root.addView(number);
        root.addView(button("测试自动直拨", v -> testCall(number.getText().toString())));
        root.addView(button("刷新状态", v -> refresh()));
        root.addView(button("打开应用设置（必要时手动授权）", v -> openAppDetails()));

        setContentView(sv);
        refresh();
    }

    private boolean has(String permission) {
        return Build.VERSION.SDK_INT < 23
                || checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean notificationsOn() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        boolean enabled = nm != null && nm.areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= 33) {
            return enabled && has(Manifest.permission.POST_NOTIFICATIONS);
        }
        return enabled;
    }

    private boolean batteryIgnored() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    private void refresh() {
        if (statusView == null || tokenView == null) return;
        StringBuilder sb = new StringBuilder();
        sb.append("拨号权限：").append(has(Manifest.permission.CALL_PHONE) ? "✔ 已授权" : "✘ 未授权");
        sb.append("（电话状态：").append(has(Manifest.permission.READ_PHONE_STATE) ? "✔" : "✘").append("）").append('\n');
        sb.append("悬浮窗/后台弹出：").append(Settings.canDrawOverlays(this) ? "✔ 已允许" : "✘ 未允许").append('\n');
        sb.append("忽略电池优化：").append(batteryIgnored() ? "✔ 已忽略" : "✘ 未忽略").append('\n');
        sb.append("精确闹钟：").append(PlanStore.canExact(this) ? "✔ 可精确" : "✘ 未允许（超时会延迟）").append('\n');
        sb.append("通知权限：").append(notificationsOn() ? "✔ 已开启" : "✘ 未开启").append('\n');
        sb.append("守护服务：").append(CallService.isRunning() ? "✔ 运行中" : "✘ 未启动");
        if (!CallService.isRunning() && CallService.lastError != null && !CallService.lastError.isEmpty()) sb.append("（").append(CallService.lastError).append("）");
        sb.append('\n');
        long deadline = PlanStore.planDeadline(this);
        if (deadline > 0) {
            sb.append("待触发：").append(PlanStore.planNumber(this))
                    .append(" · ").append(deadline).append('\n');
        }
        statusView.setText(sb.toString());
        tokenView.setText("配对令牌：\n" + PlanStore.token(this));
        refreshSims();
    }

    private void refreshSims() {
        if (simView == null) return;
        simView.removeAllViews();
        if (!has(Manifest.permission.READ_PHONE_STATE)) {
            TextView t = new TextView(this);
            t.setText("先授予电话状态权限才能列出 SIM 卡");
            simView.addView(t);
            return;
        }
        try {
            TelecomManager tm = (TelecomManager) getSystemService(Context.TELECOM_SERVICE);
            List<PhoneAccountHandle> accounts = tm == null ? null : tm.getCallCapablePhoneAccounts();
            if (accounts == null || accounts.isEmpty()) {
                TextView t = new TextView(this);
                t.setText("没读到可通话的 SIM 卡");
                simView.addView(t);
                return;
            }
            String saved = PlanStore.simHandle(this);
            String def = "";
            try {
                PhoneAccountHandle d = tm.getDefaultOutgoingPhoneAccount("tel");
                if (d != null) def = PlanStore.encodeHandle(d);
            } catch (Exception ignored) {}
            for (int i = 0; i < accounts.size(); i++) {
                PhoneAccountHandle h = accounts.get(i);
                String label = h.getId();
                String extra = "";
                try {
                    PhoneAccount pa = tm.getPhoneAccount(h);
                    if (pa != null) {
                        CharSequence l = pa.getLabel();
                        if (l != null) label = l.toString();
                        Uri addr = pa.getAddress();
                        if (addr != null) extra = " " + addr.getSchemeSpecificPart();
                    }
                } catch (Exception ignored) {}
                boolean active = saved.isEmpty()
                        ? (def.isEmpty() ? i == 0 : def.equals(PlanStore.encodeHandle(h)))
                        : saved.equals(PlanStore.encodeHandle(h));
                Button b = new Button(this);
                b.setText((active ? "✔ " : "○ ") + label + extra);
                b.setAllCaps(false);
                final String flat = PlanStore.encodeHandle(h);
                b.setOnClickListener(v -> {
                    PlanStore.setSimHandle(this, flat);
                    refreshSims();
                    Toast.makeText(this, "已选拨号 SIM", Toast.LENGTH_SHORT).show();
                });
                simView.addView(b);
            }
        } catch (Exception e) {
            TextView t = new TextView(this);
            t.setText("读取 SIM 列表失败：" + e.getMessage());
            simView.addView(t);
        }
    }

    private void createAlertChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(AlarmReceiver.ALERT_CHANNEL,
                    "安全直拨提醒", NotificationManager.IMPORTANCE_HIGH);
            nm.createNotificationChannel(ch);
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_PERMS);
        } else {
            Toast.makeText(this, "这个系统版本无需手动授予通知权限", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        refresh();
    }

    private void openOverlaySettings() {
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            openAppDetails();
        }
    }

    private void openBatterySettings() {
        try {
            startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
            } catch (Exception e2) {
                openAppDetails();
            }
        }
    }

    private void openExactAlarmSettings() {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                openAppDetails();
            }
        } else {
            Toast.makeText(this, "这个 Android 版本不需要额外允许", Toast.LENGTH_SHORT).show();
        }
    }

    private void openMiuiAutostart() {
        try {
            Intent i = new Intent("miui.intent.action.OP_AUTO_START");
            i.addCategory(Intent.CATEGORY_DEFAULT);
            startActivity(i);
        } catch (Exception e) {
            openAppDetails();
        }
    }

    private void openAppDetails() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + getPackageName())));
        } catch (Exception ignored) {}
    }

    private void startGuard() {
        Intent i = new Intent(this, CallService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
            Toast.makeText(this, "守护服务已启动", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "启动失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
        refresh();
    }

    private void copyToken() {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("safety-token", PlanStore.token(this)));
        Toast.makeText(this, "已复制令牌", Toast.LENGTH_SHORT).show();
    }

    private void resetToken() {
        new AlertDialog.Builder(this)
                .setTitle("重置配对令牌？")
                .setMessage("重置后，DSH 的『安全警报』里要重新填新令牌，旧的会失效。")
                .setPositiveButton("重置", (d, w) -> {
                    PlanStore.resetToken(this);
                    refresh();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void testCall(String raw) {
        String n = CallExecutor.normalize(raw);
        if (n.isEmpty()) {
            Toast.makeText(this, "号码不对", Toast.LENGTH_SHORT).show();
            return;
        }
        if (!has(Manifest.permission.CALL_PHONE)) {
            Toast.makeText(this, "先点①授予拨号权限", Toast.LENGTH_SHORT).show();
            return;
        }
        String used = CallExecutor.place(this, n, "call");
        Toast.makeText(this,
                "call".equals(used) ? "已发起直拨（测试）"
                        : "dial".equals(used) ? "已打开拨号盘（紧急号码或权限不足）"
                        : "拨号失败",
                Toast.LENGTH_SHORT).show();
    }
}
