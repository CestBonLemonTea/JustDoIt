package app.justdoit.training;

import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;

/**
 * 语音控制插件：把系统 SpeechRecognizer 包成「持续听、把识别文本丢给 JS」。
 *
 * 为什么不用网页的 Web Speech API：
 * Android WebView 里没有 SpeechRecognition，它只在 Chrome 里且依赖 Google 服务。
 * 所以只能走原生 android.speech.SpeechRecognizer，JS 侧只做关键词匹配和阶段门控。
 *
 * 这个插件只负责「听 + 转发文本」，不做关键词判断 —— 阶段门控在状态机那边，
 * 原生层保持通用，也避免把训练逻辑写进 Java。
 *
 * 注意：识别引擎是否可用、是否要联网，取决于手机 ROM 装了什么识别服务；
 * 不可用时 JS 会直接退回手动按钮，不阻塞训练。
 */
@CapacitorPlugin(
        name = "VoiceCommand",
        permissions = {
                @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
        }
)
public class VoiceCommandPlugin extends Plugin {

    private final Handler handler = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean wantListening = false;
    private boolean active = false;
    private String lastEmit = "";

    private final Runnable restartRunnable = new Runnable() {
        @Override
        public void run() {
            active = false;
            startInternal();
        }
    };

    private final RecognitionListener listener = new RecognitionListener() {
        @Override
        public void onReadyForSpeech(Bundle params) {
        }

        @Override
        public void onBeginningOfSpeech() {
        }

        @Override
        public void onRmsChanged(float rmsdB) {
        }

        @Override
        public void onBufferReceived(byte[] buffer) {
        }

        @Override
        public void onEndOfSpeech() {
        }

        @Override
        public void onEvent(int eventType, Bundle params) {
        }

        @Override
        public void onPartialResults(Bundle partialResults) {
            emitResults(partialResults, "partial");
        }

        @Override
        public void onResults(Bundle results) {
            emitResults(results, "result");
            active = false;
            scheduleRestart(100);
        }

        @Override
        public void onError(int error) {
            active = false;
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                wantListening = false;
                JSObject data = new JSObject();
                data.put("code", "permission");
                notifyListeners("error", data);
                return;
            }
            // 没听到 / 静音超时是常态，马上重开；其它错误放慢一点，避免死循环刷错误
            long delay = (error == SpeechRecognizer.ERROR_NO_MATCH
                    || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) ? 80 : 500;
            scheduleRestart(delay);
        }
    };

    private Intent buildIntent() {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        // 默认静音 1 秒左右就结束一段，导致频繁重启；拉长一点，减少重启次数和提示音
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
        intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2500L);
        return intent;
    }

    private void emitResults(Bundle bundle, String kind) {
        ArrayList<String> list = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (list == null || list.isEmpty()) return;
        String text = list.get(0);
        if (text == null || text.isEmpty()) return;
        // 同一条 partial 会重复回调，去重后再发给 JS
        if (text.equals(lastEmit)) return;
        lastEmit = text;
        JSObject data = new JSObject();
        data.put("text", text);
        data.put("kind", kind);
        notifyListeners("text", data);
    }

    private void scheduleRestart(long delayMs) {
        if (!wantListening) return;
        handler.removeCallbacks(restartRunnable);
        handler.postDelayed(restartRunnable, delayMs);
    }

    private void startInternal() {
        if (!wantListening || active) return;
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(listener);
            }
            lastEmit = "";
            recognizer.startListening(buildIntent());
            active = true;
        } catch (Exception e) {
            active = false;
            scheduleRestart(800);
        }
    }

    private void stopInternal() {
        handler.removeCallbacks(restartRunnable);
        active = false;
        if (recognizer != null) {
            try {
                recognizer.cancel();
            } catch (Exception ignored) {
            }
            try {
                recognizer.destroy();
            } catch (Exception ignored) {
            }
            recognizer = null;
        }
        lastEmit = "";
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        boolean ok = SpeechRecognizer.isRecognitionAvailable(getContext());
        ret.put("available", ok);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestMic(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("mic", call, "micPermCallback");
    }

    @PermissionCallback
    private void micPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("mic") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            call.reject("no-permission");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject("unavailable");
            return;
        }
        wantListening = true;
        handler.post(new Runnable() {
            @Override
            public void run() {
                startInternal();
            }
        });
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        wantListening = false;
        handler.post(new Runnable() {
            @Override
            public void run() {
                stopInternal();
            }
        });
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        wantListening = false;
        stopInternal();
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnPause() {
        // 退到后台立刻停麦克风，省电也避免隐私问题
        handler.post(new Runnable() {
            @Override
            public void run() {
                stopInternal();
            }
        });
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (wantListening) {
            handler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    startInternal();
                }
            }, 200);
        }
    }
}
