/**
 * Web Speech API + optional Web Audio microphone volume meter.
 */
export class VoiceRecorder {
  constructor({ onInterim, onFinal, onLevel, onStart, onEnd, onError }) {
    this.onInterim = onInterim || (() => {});
    this.onFinal = onFinal || (() => {});
    this.onLevel = onLevel || (() => {});
    this.onStart = onStart || (() => {});
    this.onEnd = onEnd || (() => {});
    this.onError = onError || (() => {});

    this.SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.isRecording = false;
    this.finalTranscript = "";
    this.interimTranscript = "";
    this.audioContext = null;
    this.mediaStream = null;
    this.rafId = null;
    this.manualStop = false;
  }

  static isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  async start(lang = "zh-TW") {
    if (!this.SpeechRecognition) {
      this.onError(
        "目前浏览器不支援 Web Speech API，请改用最新版 Chrome、Edge 或 Safari，或直接在下方文字框输入日程。"
      );
      return false;
    }

    if (this.isRecording) {
      this.stop();
      return false;
    }

    this.finalTranscript = "";
    this.interimTranscript = "";
    this.manualStop = false;

    const recognition = new this.SpeechRecognition();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      this.isRecording = true;
      this.onStart();
    };

    recognition.onresult = (event) => {
      let interim = "";
      let finalChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript || "";
        if (res.isFinal) {
          finalChunk += transcript;
        } else {
          interim += transcript;
        }
      }
      if (finalChunk) {
        this.finalTranscript = (this.finalTranscript + finalChunk).trim();
      }
      this.interimTranscript = interim;
      this.onInterim(this.finalTranscript, this.interimTranscript);
    };

    recognition.onerror = (event) => {
      const msgMap = {
        "not-allowed": "麦克风权限被拒绝，请在浏览器网址列允许使用麦克风。",
        "service-not-allowed": "浏览器语音服务被禁止，请检查网站权限设定。",
        "audio-capture": "找不到可用的麦克风装置，请确认麦克风已连接。",
        "no-speech": "没有侦测到语音内容，请靠近麦克风再试一次。",
        network: "语音辨识网路连线异常，请确认网路畅通。",
        aborted: ""
      };
      const message =
        event.error in msgMap
          ? msgMap[event.error]
          : `语音辨识发生错误（${event.error}）。`;
      if (message) {
        this.onError(message);
      }
    };

    recognition.onend = () => {
      const combined = (this.finalTranscript + " " + this.interimTranscript).trim();
      this.isRecording = false;
      this._stopAudioMeter();
      this.onEnd(combined, this.manualStop);
      if (combined) {
        this.onFinal(combined);
      }
    };

    this.recognition = recognition;

    try {
      recognition.start();
      this._startAudioMeter().catch(() => {
        // Optional meter only; SpeechRecognition can still operate independently.
      });
      return true;
    } catch (err) {
      this.isRecording = false;
      this._stopAudioMeter();
      this.onError(`无法启动录音：${err.message || err}`);
      return false;
    }
  }

  stop() {
    this.manualStop = true;
    if (this.recognition && this.isRecording) {
      try {
        this.recognition.stop();
      } catch {
        // ignore double stop
      }
    }
    this._stopAudioMeter();
  }

  async _startAudioMeter() {
    if (!navigator.mediaDevices?.getUserMedia) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.audioContext = new AudioCtx();
    const source = this.audioContext.createMediaStreamSource(this.mediaStream);
    const analyser = this.audioContext.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);

    const data = new Uint8Array(analyser.frequencyBinCount);
    const tick = () => {
      if (!this.isRecording) return;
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
