package app.justdoit.training;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 立即投递一条倒计时通知。
 *
 * 用在「App 在后台、JS 还活着、但系统闹钟被推迟」的场景：
 * 与其等系统，不如让 JS 自己把通知发出去 —— NotificationManager 是同步调用，立刻可见。
 *
 * 通知的构建逻辑统一在 AlarmReceiver.post()，保证两条路径样式、渠道、id 完全一致。
 */
@CapacitorPlugin(name = "CountdownNotify")
public class CountdownNotifyPlugin extends Plugin {

    @PluginMethod
    public void post(PluginCall call) {
        String title = call.getString("title", "训练提醒");
        String body = call.getString("body", "");
        boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));
        AlarmReceiver.post(getContext(), title, body, silent);
        call.resolve();
    }
}
