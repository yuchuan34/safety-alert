package dev.edwin.safetycall;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** 闹钟到点：按保存的计划直拨或打开拨号盘。 */
public class AlarmReceiver extends BroadcastReceiver {
    static final String ALERT_CHANNEL = "safety_alerts";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!PlanStore.ACTION_FIRE.equals(intent.getAction())) return;
        String number = PlanStore.planNumber(context);
        String mode = PlanStore.planMode(context);
        if (number.isEmpty()) return;
        PlanStore.clearPlan(context);
        String used = CallExecutor.place(context, number, mode);

        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(ALERT_CHANNEL, "安全直拨提醒", NotificationManager.IMPORTANCE_HIGH);
                nm.createNotificationChannel(ch);
            }
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(context, ALERT_CHANNEL)
                    : new Notification.Builder(context);
            String text;
            if ("call".equals(used)) text = "正在自动拨打：" + number;
            else if ("dial".equals(used)) text = "已打开拨号盘：" + number;
            else text = "拨号失败，请手动拨打：" + number;
            b.setSmallIcon(android.R.drawable.ic_dialog_alert)
                    .setContentTitle("安全直拨")
                    .setContentText(text)
                    .setAutoCancel(true);
            nm.notify(4202, b.build());
        } catch (Exception ignored) {}
    }
}
