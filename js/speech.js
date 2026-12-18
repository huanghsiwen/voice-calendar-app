/**
 * Web Speech API + Android/iOS compatibility + MediaRecorder fallback for Gemini Audio.
 */
const IS_ANDROID = /Android/i.test(navigator.userAgent || "");
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
const IS_MOBILE = IS_ANDROID || IS_IOS;

export class VoiceRecorder {
  constructor({ onInterim, onFinal, onAudioReady, onLevel, onStart, onEnd, onError, onStatus }) {
    this.onInterim = onInterim || (() => {});
    this.onFinal = onFinal || (() => {});
    this.onAudioReady = onAudioReady || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onStart = onStart || (() => {});
    this.onEnd = onEnd || (() => {});
    this.onError = onError || (() => {});
    this.onStatus = onStatus || (() => {});

    this.SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.isRecording = false;
    this.isStarting = false;
    this.activeEngine = "speech"; // "speech" | "audio"
    this.finalTranscript = "";
    this.interimTranscript = "";
    this.audioContext = null;
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.rafId = null;
    this.startTimer = null;
    this.manualStop = false;
    this.hadError = false;
  }

  static isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  static isAudioRecordSupported() {
    return Boolean(navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined");
  }

  start(lang = "zh-TW", { mode = "auto", hasGeminiKey = false } = {}) {
    if (this.isRecording || this.isStarting) {
      this.stop();
      return false;
    }

    const useAudioMode =
      mode === "audio" ||
      (!this.SpeechRecognition && hasGeminiKey && VoiceRecorder.isAudioRecordSupported());

    if (useAudioMode) {
      return this._startAudioRecording();
    }

    if (!this.SpeechRecognition) {
      this.onError(
        "目前浏览器不支援 Web Speech API。请改用最新版 Chrome，或在设定填入 Gemini API Key 后切换为「AI 录音直传」模式。"
      );
      return false;
    }

    return this._startWebSpeech(lang);
  }

  _startWebSpeech(lang) {
    this.activeEngine = "speech";
    this.finalTranscript = "";
    this.interimTranscript = "";
    this.manualStop = false;
    this.hadError = false;
    this.isStarting = true;

    const recognition = new this.SpeechRecognition();
    recognition.lang = lang;
    // Android Chrome breaks or duplicates text with continuous=true; use single-utterance mode on Android.
    recognition.continuous = !IS_ANDROID;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    this.onStatus("正在启动语音识别…");

    // Guard against browsers where start() silently hangs without firing onstart/onerror
    this._clearStartTimer();
    this.startTimer = setTimeout(() => {
      if (this.isStarting && !this.isRecording) {
        this.isStarting = false;
        try {
          recognition.abort();
        } catch {
          // ignore
        }
        this.onError(
          "语音识别启动超时（常见于部分安卓系统未启用 Google 语音服务）。请切换为「AI 录音直传」模式重试！",
          { suggestAudioFallback: true }
        );
      }
    }, 5000);

    recognition.onstart = () => {
      this._clearStartTimer();
      this.isStarting = false;
      this.isRecording = true;
      this.onStart("speech");
    };

    recognition.onresult = (event) => {
      const finalParts = [];
      const interimParts = [];

      // Rebuild from index 0 to avoid Android Chrome duplicate-append glitches
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const text = (res[0]?.transcript || "").trim();
        if (!text) continue;
        if (res.isFinal) {
          // Deduplicate consecutive identical final segments emitted by some Android Chrome builds
          if (finalParts.length === 0 || finalParts[finalParts.length - 1] !== text) {
            finalParts.push(text);
          }
        } else {
          interimParts.push(text);
        }
      }

      this.finalTranscript = finalParts.join(" ").trim();
      this.interimTranscript = interimParts.join(" ").trim();
      this.onInterim(this.finalTranscript, this.interimTranscript);
    };

    recognition.onerror = (event) => {
      this._clearStartTimer();
      this.isStarting = false;
      const errCode = event.error || "unknown";
      if (errCode === "aborted" && this.manualStop) {
        return;
      }
      this.hadError = true;

      const msgMap = {
        "not-allowed": "麦克风权限被拒绝，请点击浏览器地址栏左侧图标允许「麦克风」权限后重试。",
        "service-not-allowed":
          "系统禁止了浏览器内置语音服务。可切换为「AI 录音直传」模式，或在系统设置中开启语音识别服务。",
        "audio-capture": "无法读取麦克风，请确认没有其他应用正在占用麦克风。",
        "no-speech": "没有听到说话内容，请靠近手机麦克风再说一次。",
        network:
          "浏览器内置语音服务连线失败（部分安卓机无法直连 Google 语音识别）。请切换为「AI 录音直传」模式！",
        "language-not-supported": "当前语言暂不被浏览器语音服务支持，请切换语言或改用「AI 录音直传」模式。",
        aborted: "语音识别被系统中断，请再点一次麦克风，或切换为「AI 录音直传」模式。"
      };
      const message =
        errCode in msgMap
          ? msgMap[errCode]
          : `语音辨识发生错误（${errCode}），建议切换为「AI 录音直传」模式。`;
      const suggestAudioFallback =
        errCode === "service-not-allowed" ||
        errCode === "network" ||
        errCode === "language-not-supported" ||
        errCode === "aborted" ||
        errCode === "audio-capture";

      this.onError(message, { code: errCode, suggestAudioFallback });
    };

    recognition.onend = () => {
      this._clearStartTimer();
      const combined = (this.finalTranscript + " " + this.interimTranscript).trim();
      this.isStarting = false;
      this.isRecording = false;
      this._stopAudioMeter();
      this.onEnd(combined, this.manualStop);
      if (combined) {
        this.onFinal(combined);
      }
    };

    this.recognition = recognition;

    try {
      // Must be called synchronously inside the click handler to keep mobile user gesture
      recognition.start();
      // IMPORTANT: Never call getUserMedia() concurrently with SpeechRecognition on Android/iOS!
      // Mobile OS audio hardware only allows one exclusive mic capture; getUserMedia kills SpeechRecognition.
      if (!IS_MOBILE) {
        this._startAudioMeter().catch(() => {
          // Optional desktop meter only
        });
      }
      return true;
    } catch (err) {
      this._clearStartTimer();
      this.isStarting = false;
      this.isRecording = false;
      this._stopAudioMeter();
      this.onError(`无法启动录音：${err.message || err}`, { suggestAudioFallback: true });
      return false;
    }
  }

  async _startAudioRecording() {
    if (!VoiceRecorder.isAudioRecordSupported()) {
      this.onError("当前浏览器不支持网页录音（MediaRecorder），请使用最新版 Chrome 或 Safari。");
      return false;
    }

    this.activeEngine = "audio";
    this.manualStop = false;
    this.hadError = false;
    this.isStarting = true;
    this.audioChunks = [];
    this.onStatus("正在请求麦克风权限…");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaStream = stream;

      const mimeCandidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus"
      ];
      const chosenMime =
        mimeCandidates.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) ||
        "";

      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      this.mediaRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.audioChunks.push(e.data);
        }
      };

      recorder.onerror = () => {
        this.isStarting = false;
        this.isRecording = false;
        this._stopAudioMeter();
        this.onError("录音过程中发生错误，请重试。");
      };

      recorder.onstop = () => {
        const chunks = this.audioChunks;
        const rawType = recorder.mimeType || chosenMime || "audio/webm";
        this.audioChunks = [];
        this.mediaRecorder = null;
        this.isStarting = false;
        this.isRecording = false;
        this._stopAudioMeter();
        this.onEnd("", this.manualStop);

        if (chunks.length > 0) {
          const blob = new Blob(chunks, { type: rawType });
          if (blob.size > 400) {
            this.onAudioReady(blob);
          } else {
            this.onError("录音时间太短，请按住说话后再点停止。");
          }
        }
      };

      recorder.start(250);
      this.isStarting = false;
      this.isRecording = true;
      this.onStart("audio");
      this._attachMeterToStream(stream);
      return true;
    } catch (err) {
      this.isStarting = false;
      this.isRecording = false;
      this._stopAudioMeter();
      const name = err?.name || "";
      if (name === "NotAllowedError" || name === "PermissionDeniedError") {
        this.onError("麦克风权限被拒绝，请在浏览器地址栏允许麦克风权限后再试。");
      } else if (name === "NotFoundError") {
        this.onError("找不到可用的麦克风装置。");
      } else {
        this.onError(`无法启动麦克风录音：${err.message || err}`);
      }
      return false;
    }
  }

  stop() {
    this.manualStop = true;
    this._clearStartTimer();

    if (this.activeEngine === "audio") {
      if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
        try {
          this.mediaRecorder.stop();
        } catch {
          this._stopAudioMeter();
        }
      } else {
        this.isStarting = false;
        this.isRecording = false;
        this._stopAudioMeter();
      }
      return;
    }

    if (this.recognition && (this.isRecording || this.isStarting)) {
      try {
        this.recognition.stop();
      } catch {
        // ignore double stop
      }
    }
    this.isStarting = false;
    this._stopAudioMeter();
  }

  _clearStartTimer() {
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
  }

  async _startAudioMeter() {
    if (!navigator.mediaDevices?.getUserMedia) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!this.isRecording && !this.isStarting) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.mediaStream = stream;
    this._attachMeterToStream(stream);
  }

  _attachMeterToStream(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !stream) return;
    try {
      this.audioContext = new AudioCtx();
      const source = this.audioContext.createMediaStreamSource(stream);
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!this.isRecording && !this.isStarting) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        const level = Math.min(1, rms * 4.5);
        this.onLevel(level);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch {
      // Optional meter only
    }
  }

  _stopAudioMeter() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.onLevel(0);
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }
}
