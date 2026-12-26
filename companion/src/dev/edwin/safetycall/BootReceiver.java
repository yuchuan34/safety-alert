package dev.edwin.safetycall;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 重启后把已保存的计划重新挂到 AlarmManager 上（AlarmManager 的闹钟重启会清空）。 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        long deadline = PlanStore.planDeadline(context);
        if (deadline > 0) {
            try { PlanStore.scheduleAlarm(context, deadline); } catch (Exception ignored) {}
        }
    }
}
