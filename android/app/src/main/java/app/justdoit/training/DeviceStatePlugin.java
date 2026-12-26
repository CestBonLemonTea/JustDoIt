package app.justdoit.training;

import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 保活自检用的设备状态：
 * 1. 是否已加入电池优化白名单（未加入时后台/息屏更容易被冻结）；
 * 2. 当前是否在通话中（来电/通话时 App 内 WebAudio 可能被系统压掉，
 *    到点前就不能把系统通知撤掉，要交给通知去响铃+弹窗）。
 *
 * 只读取状态、不申请敏感权限：AudioManager.getMode() 和
 * PowerManager.isIgnoringBatteryOptimizations() 都不需要运行时授权。
 */
@CapacitorPlugin(name = "DeviceState")
public class DeviceStatePlugin extends Plugin {

    @PluginMethod
    public void state(PluginCall call) {
        Context ctx = getContext();
        boolean ignoring = false;
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) ignoring = pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        } catch (Exception ignoredEx) {
            // 个别 ROM 不提供这个查询，按「未忽略」处理
        }

        int audioMode = -1;
        boolean inCall = false;
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                audioMode = am.getMode();
                inCall = audioMode == AudioManager.MODE_IN_CALL
                        || audioMode == AudioManager.MODE_IN_COMMUNICATION
                        || audioMode == AudioManager.MODE_RINGTONE;
            }
        } catch (Exception ignoredEx) {
            // 拿不到音频状态时按「未通话」处理，保持原行为
        }

        JSObject ret = new JSObject();
        ret.put("ignoringBatteryOptimizations", ignoring);
        ret.put("audioMode", audioMode);
        ret.put("inCall", inCall);
        call.resolve(ret);
    }

    /** 打开系统的电池优化设置（优先直接请求忽略本 App，失败则退回列表页） */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context ctx = getContext();
        boolean ok = false;
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            i.setData(Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            ok = true;
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                ok = true;
            } catch (Exception e2) {
                try {
                    Intent i = new Intent(Settings.ACTION_SETTINGS);
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                    ok = true;
                } catch (Exception ignored) {
                    ok = false;
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        call.resolve(ret);
    }
}
