package app.justdoit.training;

import android.app.Activity;
import android.view.WindowManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 训练中保持屏幕常亮（设置里的「训练中不息屏」）。
 *
 * 之前 JS 侧找的是 Capacitor 插件 KeepAwake，但原生工程里根本没注册，
 * 只能退回 Web 的 navigator.wakeLock —— Android WebView 里并不保证有，
 * 结果这个开关开了也照样息屏。这里用 Activity 的 FLAG_KEEP_SCREEN_ON 兜底：
 * 只在窗口可见时生效，切后台不会强制亮屏，回到前台继续有效。
 */
@CapacitorPlugin(name = "KeepAwake")
public class KeepAwakePlugin extends Plugin {

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (!activity.isFinishing() && !activity.isDestroyed()) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void allowSleep(PluginCall call) {
        final Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (!activity.isFinishing() && !activity.isDestroyed()) {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }
        call.resolve();
    }
}
