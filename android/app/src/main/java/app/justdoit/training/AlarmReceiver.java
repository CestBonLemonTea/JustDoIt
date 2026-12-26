package app.justdoit.training;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;

/**
 * 闹钟到点的接收器。
 *
 * 由 ExactAlarmPlugin 用 AlarmManager.setAlarmClock 排出来的 PendingIntent 触发。
 *
 * 为什么不继续用 LocalNotifications 的 setExactAndAllowWhileIdle：
 * 实测（日志 23:57:28 排 23:58:58 → 23:59:49 仍未投递）在国产 ROM 上，
 * 即使「精确闹钟已授权」，后台闹钟依然被推迟 50 秒以上。
 * setAlarmClock 是系统认定的「用户可见闹钟」，Doze 和厂商省电策略都不会推迟它，
 * 而且 App 被杀掉也能收到 —— 这是唯一能保证准点的机制。
 */
public class AlarmReceiver extends BroadcastReceiver {

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";

    /** 和 MainActivity / notify.ts 里的渠道保持一致 */
    private static final String CHANNEL_ID = "countdown_v3";
    /** 和 LocalNotifications / CountdownNotifyPlugin 用的 id 一致 */
    static final int NOTIFICATION_ID = 1001;

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String title = intent.getStringExtra(EXTRA_TITLE);
        String body = intent.getStringExtra(EXTRA_BODY);
        post(ctx, title, body, false);
    }

    /** 构建并投递通知。CountdownNotifyPlugin 也复用这个方法，保证两处样式一致 */
    static void post(Context ctx, String title, String body, boolean silent) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                ctx,
                0,
                open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setContentTitle(title == null || title.isEmpty() ? "训练提醒" : title)
                .setContentText(body == null ? "" : body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body == null ? "" : body))
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentIntent(contentIntent)
                .setAutoCancel(true)
                // 每次都要响，不要因为同 id 已存在就被静默更新
                .setOnlyAlertOnce(false)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                // 闹钟类别：通话/静音等场景下更容易被系统按「闹钟」放行，锁屏也直接显示内容
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true);

        // Android 8 以下没有渠道，声音/震动要挂在通知本身上
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            Uri sound = Uri.parse("android.resource://" + ctx.getPackageName() + "/raw/countdown");
            builder.setSound(sound)
                    .setVibrate(new long[]{0, 300, 150, 300, 150, 500})
                    .setDefaults(NotificationCompat.DEFAULT_LIGHTS);
        }

        // App 内已经用 WebAudio 播过铃声时，这里就静音，避免两个声音叠在一起
        if (silent) builder.setSilent(true);

        try {
            nm.notify(NOTIFICATION_ID, builder.build());
            // 记下最近一次投递时间：通知被点开/划掉后 isShown 就查不到了，
            // JS 靠这个时间判断「这次到点到底响没响过」，避免回前台又补响一遍
            ctx.getApplicationContext()
                    .getSharedPreferences("jdo_alarm", Context.MODE_PRIVATE)
                    .edit()
                    .putLong("lastPostedAt", System.currentTimeMillis())
                    .apply();
        } catch (SecurityException e) {
            // 通知权限被撤销时会抛这个，静默失败即可
        }
    }
}
