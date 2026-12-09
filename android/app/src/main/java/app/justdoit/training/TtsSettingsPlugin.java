package app.justdoit.training;

import android.content.Intent;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 打开系统的「文字转语音输出」设置页。
 *
 * 为什么不复用 @capacitor-community/text-to-speech 的 openInstall()：
 * 它发的是 ACTION_CHECK_TTS_DATA —— 这个 action 在 API 23 就废弃了；
 * 而且它先 resolveActivity 再 startActivity，在 Android 11+ 的包可见性限制下
 * resolveActivity 直接返回 null，于是「点了什么都不发生」。
 * （个别 ROM 上能解析到一个立刻自己关掉的页面，表现就是背景闪一下。）
 *
 * 这里改成「直接 startActivity + 逐个兜底」：
 * 不查 resolveActivity，而是依次尝试几个已知的 Settings action，
 * 抛 ActivityNotFoundException 就试下一个，全都失败才 reject。
 */
@CapacitorPlugin(name = "TtsSettings")
public class TtsSettingsPlugin extends Plugin {

    /** 前两个是 TTS 专属页面，后两个是兜底（用户得自己找一下） */
    private static final String[] CANDIDATES = {
            "com.android.settings.TTS_SETTINGS",
            "com.android.settings.accessibility.TextReadingSettings",
            Settings.ACTION_ACCESSIBILITY_SETTINGS,
            Settings.ACTION_SETTINGS,
    };

    @PluginMethod
    public void open(PluginCall call) {
        Exception last = null;
        for (int i = 0; i < CANDIDATES.length; i++) {
            String action = CANDIDATES[i];
            try {
                Intent intent = new Intent(action);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);

                JSObject ret = new JSObject();
                ret.put("action", action);
                // exact=false 表示没落到 TTS 专属页，JS 侧要提示用户自己找入口
                ret.put("exact", i < 2);
                call.resolve(ret);
                return;
            } catch (Exception e) {
                last = e;
            }
        }
        call.reject(last == null ? "打不开系统语音设置" : String.valueOf(last.getMessage()));
    }
}
