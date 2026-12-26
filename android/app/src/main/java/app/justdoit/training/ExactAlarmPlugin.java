package app.justdoit.training;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.service.notification.StatusBarNotification;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 用 AlarmManager.setAlarmClock 排一个「休息结束」闹钟。
 *
 * 为什么不用 LocalNotifications 的 setExactAndAllowWhileIdle：
 * 国产 ROM 会在后台把它推迟几十秒（实测 51 秒仍未投递），
 * 而 setAlarmClock 在系统里被登记成「用户可见闹钟」，
 * Doze、App Standby、厂商省电策略都不会推迟它，App 被杀也能触发。
 *
 * 代价是状态栏会显示一个闹钟图标 —— 对「休息 90 秒后必须响」这个需求来说值得。
 */
@CapacitorPlugin(name = "ExactAlarm")
public class ExactAlarmPlugin extends Plugin {

    private static final int REQUEST_CODE = 1001;

    private PendingIntent alarmIntent(Context ctx, String title, String body) {
        Intent i = new Intent(ctx, AlarmReceiver.class);
        i.putExtra(AlarmReceiver.EXTRA_TITLE, title);
        i.putExtra(AlarmReceiver.EXTRA_BODY, body);
        return PendingIntent.getBroadcast(
                ctx,
                REQUEST_CODE,
                i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    @PluginMethod
    public void set(PluginCall call) {
        long at = call.getLong("at", 0L);
        String title = call.getString("title", "训练提醒");
        String body = call.getString("body", "");

        if (at <= System.currentTimeMillis()) {
            call.reject("到点时间已过");
            return;
        }

        Context ctx = getContext();
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) {
            call.reject("拿不到 AlarmManager");
            return;
        }

        // 精确闹钟权限：Android 12+ 用户可能关掉。关掉了会退化成非精确，但至少还会响
        boolean exact = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            exact = am.canScheduleExactAlarms();
        }

        try {
            PendingIntent pi = alarmIntent(ctx, title, body);
            am.cancel(pi);

            if (exact) {
                // 点闹钟图标进 App
                Intent open = new Intent(ctx, MainActivity.class);
                open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent show = PendingIntent.getActivity(
                        ctx,
                        0,
                        open,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), pi);
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("exact", exact);
            call.resolve(ret);
        } catch (SecurityException e) {
            call.reject("没有精确闹钟权限：" + e.getMessage());
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "排闹钟失败" : e.getMessage());
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        Context ctx = getContext();
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            am.cancel(alarmIntent(ctx, null, null));
        }
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(AlarmReceiver.NOTIFICATION_ID);
        }
        call.resolve();
    }

    /**
     * 只收掉通知栏里的 1001，不动 AlarmManager 里可能还排着的闹钟。
     * 用户已经处理完到点提醒（继续训练 / 退出训练）后，把那条旧通知清掉，
     * 避免通知栏一直挂着「休息结束」。
     */
    @PluginMethod
    public void dismissNotification(PluginCall call) {
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(AlarmReceiver.NOTIFICATION_ID);
        } catch (Exception e) {
            // 取消失败不影响任何功能
        }
        call.resolve();
    }

    /**
     * 通知栏里还有没有这条提醒？
     *
     * 注意这是「是否已投递」，不是「是否还在闹钟队列」—— AlarmManager 没有查询接口。
     * 调用方用它区分「已经弹出来了（别再补发）」和「还没弹（该兜底）」，
     * 这个语义正好够用。
     */
    @PluginMethod
    public void isShown(PluginCall call) {
        boolean shown = false;
        long lastPostedAt = 0L;
        try {
            NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                for (StatusBarNotification sbn : nm.getActiveNotifications()) {
                    if (sbn.getId() == AlarmReceiver.NOTIFICATION_ID) {
                        shown = true;
                        break;
                    }
                }
            }
            lastPostedAt = getContext()
                    .getApplicationContext()
                    .getSharedPreferences("jdo_alarm", Context.MODE_PRIVATE)
                    .getLong("lastPostedAt", 0L);
        } catch (Exception e) {
            // 查询失败当作「没显示」，宁可多发一条也别漏
            shown = false;
        }
        JSObject ret = new JSObject();
        ret.put("shown", shown);
        // 最近一次投递时间（毫秒）：即使通知已被点开/划掉也能知道响过
        ret.put("lastPostedAt", lastPostedAt);
        call.resolve(ret);
    }
}
