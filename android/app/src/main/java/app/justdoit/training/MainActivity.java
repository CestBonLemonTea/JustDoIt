package app.justdoit.training;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.KeyEvent;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** 通知渠道 ID。改了这里，src/platform/notify.ts 与 AlarmReceiver 里的 CHANNEL_ID 要同步改 */
    private static final String CHANNEL_ID = "countdown_v3";
    /**
     * 旧渠道：创建时震动/声音属性已被系统冻结，改代码不生效，只能换新 id 后删掉旧的。
     * countdown：v1.9 之前的旧渠道；countdown_v2：USAGE_NOTIFICATION 时代（来电时可能被压掉）。
     */
    private static final String[] LEGACY_CHANNEL_IDS = {"countdown", "countdown_v2"};

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(CountdownNotifyPlugin.class);
        registerPlugin(AppControlPlugin.class);
        registerPlugin(LoudTtsPlugin.class);
        registerPlugin(ExactAlarmPlugin.class);
        registerPlugin(TtsSettingsPlugin.class);
        registerPlugin(VoiceCommandPlugin.class);
        registerPlugin(KeepAwakePlugin.class);
        registerPlugin(DeviceStatePlugin.class);
        super.onCreate(savedInstanceState);
        setupCountdownChannel();
    }

    /**
     * 音量键 / 耳机线控键做「下一组 / 换边」（v1.16.1）。
     *
     * 只有按键控制开启、且处于可推进阶段时，VoiceCommandPlugin.isMappedKey 才返回 true；
     * 这时 DOWN/UP 都要消费掉（返回 true），否则按一下还会顺带把音量调了。
     * 长按重复事件（repeatCount > 0）只消费不触发，避免一次长按连跳好几组。
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (VoiceCommandPlugin.isMappedKey(code)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                VoiceCommandPlugin.handleKeyEvent(code);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    /**
     * 在原生层建渠道。
     *
     * 两个原因必须在这里做，而不是交给 JS 插件：
     * 1. Android 8+ 的渠道一旦创建就**不可修改**（声音、震动、重要度全冻结）。
     *    旧渠道的震动被关掉之后，改代码永远不生效 —— 只能换新 id。
     * 2. 插件只暴露 enableVibration(boolean)，没法设震动节奏；
     *    这里能给出「长震—短停—长震」的节奏，训练时更容易被感觉到。
     */
    private void setupCountdownChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;

        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "训练计时",
                NotificationManager.IMPORTANCE_HIGH
        );
        channel.setDescription("动作计时与休息结束提醒");
        channel.enableVibration(true);
        // 0ms 延迟 → 震 300 → 停 150 → 震 300 → 停 150 → 震 500
        channel.setVibrationPattern(new long[]{0, 300, 150, 300, 150, 500});
        channel.enableLights(true);
        // 锁屏上也直接显示标题和内容（默认 PRIVATE 在安全锁屏上会被隐藏）
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

        /**
         * 用「闹钟」音频用途而不是普通通知：
         * - 来电 / 通话中，通知音量（RING/NOTIFICATION）会被系统压掉或静音，闹钟音量不会；
         * - 静音模式下闹钟通常仍被允许（除非用户把闹钟也静音），更适合「到点必须响」。
         */
        Uri sound = Uri.parse("android.resource://" + getPackageName() + "/raw/countdown");
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        channel.setSound(sound, attrs);

        nm.createNotificationChannel(channel);

        for (String legacy : LEGACY_CHANNEL_IDS) {
            try {
                nm.deleteNotificationChannel(legacy);
            } catch (Exception ignored) {
                // 没有旧渠道或系统不支持，忽略
            }
        }
    }
}
