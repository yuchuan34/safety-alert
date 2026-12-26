package dev.edwin.safetycall;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.telecom.PhoneAccountHandle;
import android.os.Build;

import java.security.SecureRandom;

/** 小存储：配对令牌和已排定的拨号计划。只在本应用私有目录里。 */
final class PlanStore {
    static final String PREFS = "safety";
    static final int PORT = 17890;
    static final String ACTION_FIRE = "dev.edwin.safetycall.FIRE";
    static final int ALARM_REQUEST = 4201;

    private PlanStore() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String token(Context c) {
        SharedPreferences p = prefs(c);
        String t = p.getString("token", "");
        if (t == null || t.length() < 16) {
            t = newToken();
            p.edit().putString("token", t).apply();
        }
        return t;
    }

    static String newToken() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x & 0xff));
        return s.toString();
    }

    static void resetToken(Context c) {
        prefs(c).edit().putString("token", newToken()).apply();
    }

    static String encodeHandle(PhoneAccountHandle h) {
        return h.getComponentName().flattenToString() + "|" + h.getId();
    }

    static PhoneAccountHandle decodeHandle(String s) {
        if (s == null) return null;
        int i = s.lastIndexOf('|');
        if (i <= 0) return null;
        ComponentName cn = ComponentName.unflattenFromString(s.substring(0, i));
        if (cn == null) return null;
        return new PhoneAccountHandle(cn, s.substring(i + 1));
    }

    static String simHandle(Context c) { return prefs(c).getString("sim_handle", ""); }
    static void setSimHandle(Context c, String handle) {
        prefs(c).edit().putString("sim_handle", handle == null ? "" : handle).apply();
    }

    static String planNumber(Context c) { return prefs(c).getString("plan_number", ""); }
    static String planMode(Context c) { return prefs(c).getString("plan_mode", "call"); }
    static long planDeadline(Context c) { return prefs(c).getLong("plan_deadline", 0L); }

    static void savePlan(Context c, String number, String mode, long deadlineMs) {
        prefs(c).edit()
                .putString("plan_number", number)
                .putString("plan_mode", mode)
                .putLong("plan_deadline", deadlineMs)
                .apply();
    }

    static void clearPlan(Context c) {
        prefs(c).edit()
                .remove("plan_number")
                .remove("plan_mode")
                .remove("plan_deadline")
                .apply();
    }

    static PendingIntent alarmIntent(Context c) {
        Intent i = new Intent(c, AlarmReceiver.class).setAction(ACTION_FIRE);
        return PendingIntent.getBroadcast(c, ALARM_REQUEST, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT >= 31) {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        }
        return true;
    }

    /** true = 精确排定；false = 只能不精确兜底。失败会抛异常。 */
    static boolean scheduleAlarm(Context c, long deadlineMs) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) throw new IllegalStateException("no alarm service");
        PendingIntent pi = alarmIntent(c);
        if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, deadlineMs, pi);
            return false;
        }
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, deadlineMs, pi);
        return true;
    }

    static void cancelAlarm(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(alarmIntent(c));
    }
}
