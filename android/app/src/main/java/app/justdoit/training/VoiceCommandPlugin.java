package app.justdoit.training;

import android.Manifest;
import android.content.res.AssetManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.KeyEvent;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.k2fsa.sherpa.onnx.FeatureConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotter;
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig;
import com.k2fsa.sherpa.onnx.KeywordSpotterResult;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;

/**
 * 训练推进控制插件（v1.16.1）：
 * 1. 离线语音关键词：内置 sherpa-onnx 3.3M 中文 KWS 模型，识别「换边 / 下一组 / 完成」。
 *    之前用系统 SpeechRecognizer，但 OPPO 等国内 ROM 没装识别服务，
 *    isRecognitionAvailable 直接返回 false —— 所以改成完全离线的模型，不依赖系统。
 * 2. 按键控制：训练中按音量上 = 下一组，音量下 = 换边（耳机线控媒体键也接）。
 *
 * 插件只负责「听 / 按键 → 发文本事件给 JS」，关键词匹配与阶段门控在 domain/voice.ts。
 */
@CapacitorPlugin(
        name = "VoiceCommand",
        permissions = {
                @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
        }
)
public class VoiceCommandPlugin extends Plugin {

    private static final String TAG = "VoiceCommand";
    private static final int SAMPLE_RATE = 16000;
    /** 每次读取 0.1 秒音频 */
    private static final int CHUNK = 1600;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();

    private volatile boolean wantListening = false;
    private volatile boolean paused = false;
    private Thread worker;
    private KeywordSpotter spotter;

    private static volatile VoiceCommandPlugin instance;
    private static volatile boolean keyCapture = false;

    @Override
    public void load() {
        instance = this;
    }

    /* ------------------------------ 能力与权限 ------------------------------ */

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        boolean ok = true;
        try {
            // 触发 sherpa 类初始化，同时验证 native 库能加载
            Class.forName("com.k2fsa.sherpa.onnx.KeywordSpotter");
        } catch (Throwable t) {
            ok = false;
        }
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

    /* ------------------------------ 离线语音监听 ------------------------------ */

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) {
            call.reject("no-permission");
            return;
        }
        synchronized (lock) {
            wantListening = true;
            paused = false;
            if (worker == null || !worker.isAlive()) {
                worker = new Thread(this::runLoop, "VoiceCommandKws");
                worker.start();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        synchronized (lock) {
            wantListening = false;
        }
        call.resolve();
    }

    private KeywordSpotter ensureSpotter() {
        if (spotter != null) return spotter;
        try {
            AssetManager assets = getContext().getAssets();

            FeatureConfig feat = new FeatureConfig();
            feat.setSampleRate(SAMPLE_RATE);
            feat.setFeatureDim(80);
            feat.setDither(0.0f);

            OnlineTransducerModelConfig trans = new OnlineTransducerModelConfig();
            trans.setEncoder("kws/encoder.int8.onnx");
            trans.setDecoder("kws/decoder.onnx");
            trans.setJoiner("kws/joiner.int8.onnx");

            OnlineModelConfig model = new OnlineModelConfig();
            model.setTransducer(trans);
            model.setTokens("kws/tokens.txt");
            model.setNumThreads(1);
            model.setDebug(false);
            model.setProvider("cpu");
            // model_type 用默认的 zipformer（本地 Python 验证时也没传），别乱改成 zipformer2

            KeywordSpotterConfig cfg = new KeywordSpotterConfig();
            cfg.setFeatConfig(feat);
            cfg.setModelConfig(model);
            cfg.setMaxActivePaths(4);
            cfg.setKeywordsFile("kws/keywords.txt");
            cfg.setKeywordsScore(1.5f);
            cfg.setKeywordsThreshold(0.25f);
            cfg.setNumTrailingBlanks(2);

            spotter = new KeywordSpotter(assets, cfg);
            return spotter;
        } catch (Throwable t) {
            Log.e(TAG, "init kws failed", t);
            spotter = null;
            return null;
        }
    }

    private AudioRecord createRecorder() {
        int min = AudioRecord.getMinBufferSize(
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufBytes = Math.max(min, CHUNK * 2 * 4);
        try {
            AudioRecord rec = new AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufBytes);
            if (rec.getState() == AudioRecord.STATE_INITIALIZED) return rec;
            rec.release();
        } catch (Throwable t) {
            Log.w(TAG, "VOICE_RECOGNITION source failed, fallback to MIC", t);
        }
        try {
            AudioRecord rec = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufBytes);
            if (rec.getState() == AudioRecord.STATE_INITIALIZED) return rec;
            rec.release();
        } catch (Throwable t) {
            Log.e(TAG, "create recorder failed", t);
        }
        return null;
    }

    private void runLoop() {
        AudioRecord recorder = null;
        OnlineStream stream = null;
        try {
            KeywordSpotter kws = ensureSpotter();
            if (kws == null) {
                fail("model");
                return;
            }
            stream = kws.createStream("");
            recorder = createRecorder();
            if (recorder == null) {
                fail("recorder");
                return;
            }
            try {
                recorder.startRecording();
            } catch (Throwable t) {
                fail("recorder");
                return;
            }

            short[] pcm = new short[CHUNK];
            while (true) {
                synchronized (lock) {
                    if (!wantListening || paused) break;
                }
                int n = recorder.read(pcm, 0, CHUNK);
                if (n <= 0) {
                    if (n == AudioRecord.ERROR_INVALID_OPERATION || n == AudioRecord.ERROR_BAD_VALUE) {
                        fail("recorder");
                        break;
                    }
                    continue;
                }
                float[] samples = new float[n];
                for (int i = 0; i < n; i++) samples[i] = pcm[i] / 32768.0f;
                stream.acceptWaveform(samples, SAMPLE_RATE);
                while (kws.isReady(stream)) {
                    kws.decode(stream);
                    KeywordSpotterResult r = kws.getResult(stream);
                    if (r != null) {
                        String kw = r.getKeyword();
                        if (kw != null && !kw.isEmpty()) {
                            kws.reset(stream);
                            emitText(kw, "kws");
                            // 检测到后丢掉这次发音余下的部分，避免同一句重复触发
                            break;
                        }
                    }
                }
            }
        } catch (Throwable t) {
            Log.e(TAG, "kws loop failed", t);
            fail("kws");
        } finally {
            if (recorder != null) {
                try {
                    recorder.stop();
                } catch (Throwable ignored) {
                }
                try {
                    recorder.release();
                } catch (Throwable ignored) {
                }
            }
            if (stream != null) {
                try {
                    stream.release();
                } catch (Throwable ignored) {
                }
            }
            synchronized (lock) {
                if (worker == Thread.currentThread()) worker = null;
                // stop → start 紧挨着发生时，worker 可能刚好退出；这里补一次重启
                if (wantListening && !paused && worker == null) {
                    worker = new Thread(this::runLoop, "VoiceCommandKws");
                    worker.start();
                }
            }
        }
    }

    private void fail(String code) {
        synchronized (lock) {
            wantListening = false;
        }
        JSObject data = new JSObject();
        data.put("code", code);
        main.post(() -> notifyListeners("error", data));
    }

    private void emitText(String text, String kind) {
        main.post(() -> {
            JSObject data = new JSObject();
            data.put("text", text);
            data.put("kind", kind);
            notifyListeners("text", data);
        });
    }

    /* ------------------------------ 音量键 / 耳机键 ------------------------------ */

    @PluginMethod
    public void setKeyCapture(PluginCall call) {
        keyCapture = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }

    private static String commandForKey(int keyCode) {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) return "下一组";
        if (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) return "换边";
        if (keyCode == KeyEvent.KEYCODE_HEADSETHOOK
                || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
                || keyCode == KeyEvent.KEYCODE_MEDIA_NEXT) return "下一组";
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PREVIOUS) return "换边";
        return null;
    }

    public static boolean isMappedKey(int keyCode) {
        return keyCapture && commandForKey(keyCode) != null;
    }

    /** 主界面 dispatchKeyEvent 调用：只有按键控制开启时才消费音量键 */
    public static boolean handleKeyEvent(int keyCode) {
        if (!keyCapture) return false;
        String text = commandForKey(keyCode);
        if (text == null) return false;
        VoiceCommandPlugin p = instance;
        if (p != null) p.emitText(text, "key");
        return true;
    }

    /* ------------------------------ 生命周期 ------------------------------ */

    @Override
    protected void handleOnPause() {
        paused = true;
        super.handleOnPause();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        paused = false;
        synchronized (lock) {
            if (wantListening && (worker == null || !worker.isAlive())) {
                worker = new Thread(this::runLoop, "VoiceCommandKws");
                worker.start();
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (lock) {
            wantListening = false;
            paused = true;
        }
        if (spotter != null) {
            try {
                spotter.release();
            } catch (Throwable ignored) {
            }
            spotter = null;
        }
        if (instance == this) instance = null;
        keyCapture = false;
        super.handleOnDestroy();
    }
}
