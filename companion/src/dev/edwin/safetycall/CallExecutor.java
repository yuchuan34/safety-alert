package dev.edwin.safetycall;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.telecom.PhoneAccountHandle;
import android.telecom.TelecomManager;
import java.util.List;

/** 真正发起呼叫/打开拨号盘的地方。 */
final class CallExecutor {
    private CallExecutor() {}

    static String normalize(String raw) {
        if (raw == null) return "";
        String s = raw.trim().replaceAll("[^0-9+]", "");
        if (s.startsWith("+")) s = "+" + s.substring(1).replace("+", "");
        else s = s.replace("+", "");
        if (s.length() < 3 || s.length() > 20) return "";
        return s;
    }

    static boolean isEmergency(String number) {
        String d = number == null ? "" : number.replaceAll("[^0-9]", "");
        switch (d) {
            case "110":
            case "112":
            case "119":
            case "120":
            case "122":
            case "911":
            case "999":
            case "000":
                return true;
            default:
                return false;
        }
    }

    /**
     * mode = "call" 普通号码直拨（失败才退到拨号盘）；mode = "dial" 只打开拨号盘。
     * 返回实际采用的方式：call / dial / failed。
     * 注意：startActivity 没抛异常不等于通话真正接通。
     */
    static String place(Context ctx, String number, String mode) {
        String n = normalize(number);
        if (n.isEmpty()) return "invalid";
        boolean wantCall = "call".equals(mode) && !isEmergency(n);
        Uri uri = Uri.fromParts("tel", n, null);
        if (wantCall) {
            // 后台被要求自动拨号时：先走 TelecomManager，不依赖“从后台拉起 Activity”的豁免。
            try {
                TelecomManager tm = (TelecomManager) ctx.getSystemService(Context.TELECOM_SERVICE);
                if (tm != null) {
                    Bundle extras = new Bundle();
                    PhoneAccountHandle handle = pickAccount(ctx, tm);
                    if (handle != null) {
                        extras.putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle);
                    }
                    tm.placeCall(uri, extras);
                    return "call";
                }
            } catch (Exception ignored) {
                // 退回 ACTION_CALL / ACTION_DIAL
            }
        }
        try {
            Intent i = new Intent(wantCall ? Intent.ACTION_CALL : Intent.ACTION_DIAL, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            return wantCall ? "call" : "dial";
        } catch (SecurityException e) {
            if (wantCall) {
                try {
                    Intent i = new Intent(Intent.ACTION_DIAL, uri);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                    return "dial";
                } catch (Exception e2) {
                    return "failed";
                }
            }
            return "failed";
        } catch (Exception e) {
            return "failed";
        }
    }

    /** 选双卡里的哪张打：用户设置过就按设置，其次系统默认，最后第一张。读不到就交给系统弹选择。 */
    private static PhoneAccountHandle pickAccount(Context ctx, TelecomManager tm) {
        try {
            List<PhoneAccountHandle> accounts = tm.getCallCapablePhoneAccounts();
            if (accounts == null || accounts.isEmpty()) return null;
            String saved = PlanStore.simHandle(ctx);
            if (saved != null && !saved.isEmpty()) {
                for (PhoneAccountHandle h : accounts) {
                    if (saved.equals(PlanStore.encodeHandle(h))) return h;
                }
            }
            PhoneAccountHandle def = tm.getDefaultOutgoingPhoneAccount("tel");
            if (def != null) {
                for (PhoneAccountHandle h : accounts) {
                    if (h.equals(def)) return h;
                }
                return def;
            }
            return accounts.get(0);
        } catch (Exception ignored) {
            return null;
        }
    }
}
