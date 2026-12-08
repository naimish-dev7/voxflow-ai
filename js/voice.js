/* ==========================================================================
   VoxFlow Voice Engine
   - Live Web Audio API AnalyserNode (7-bar 60fps waveform)
   - Web Speech API streaming recognition (continuous + interimResults)
   - Whisper Mode low-volume boost
   - Seamless progressive voice stream simulator fallback
   - Enforces Wispr Flow's 5-minute (300s) dictation cap
   ========================================================================== */

import { MAX_SESSION_SECONDS } from './data.js';

const FALLBACK_SAMPLES_BY_LANG = {
  'en-US': [
    'hey um like let us sync on Friday I mean Saturday at 8:00 actually make that 9:30 am on Vercel',
    'um first tighten the lavender pill dock second test Kubernetes pods third check my email'
  ],
  'hi-IN': [
    'नमस्ते um मैं like कल सुबह 8:00 actually make that 9:30 बजे meeting join करूँगा',
    'uh आज का update पहले VoxFlow build test करना है दूसरा Vercel पर deploy करना है'
  ],
  'hi-Latn': [
    'hey yaar matlab uh meeting Friday I mean Saturday ko 8:00 actually make that 9:30 pm rakhte hain',
    'uh matlab aaj ka plan first VoxFlow test karna hai second Vercel deploy check karna hai'
  ]
};

function resolveRecognitionLang(code) {
  if (!code || code === 'hi-Latn') return 'en-IN';
  return code;
}

export class VoiceEngine {
  constructor() {
    this.isActive = false;
    this.startTime = 0;
    this.rafId = null;
    this.timerId = null;
    this.simTimerId = null;

    this.mediaStream = null;
    this.audioCtx = null;
    this.gainNode = null;
    this.analyser = null;
    this.freqData = null;

    this.recognition = null;
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.isSimulated = false;
    this.callbacks = {};
    this.whisperMode = false;
    this.activeLang = 'en-US';
  }

  setWhisperMode(enabled) {
    this.whisperMode = Boolean(enabled);
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setTargetAtTime(this.whisperMode ? 2.8 : 1.0, this.audioCtx.currentTime, 0.04);
    }
  }

  static isSpeechSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  static async checkMicPermission() {
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      return false;
    }
  }

  async start(options = {}) {
    if (this.isActive) return;

    this.isActive = true;
    this.startTime = Date.now();
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.whisperMode = Boolean(options.whisperMode);
    this.activeLang = options.lang || 'en-US';
    this.callbacks = options;
    this.isSimulated = Boolean(options.forceSimulated);

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    // Attempt live mic stream + Web Speech API unless simulated requested
    if (!this.isSimulated && SpeechRec) {
      try {
        await this.setupAudioAnalyser();
        this.setupSpeechRecognition(SpeechRec, resolveRecognitionLang(this.activeLang));
      } catch {
        // Gracefully degrade to simulated mode if mic blocked or unavailable
        this.isSimulated = true;
      }
    } else if (!this.isSimulated && !SpeechRec) {
      // Try mic analyser for real waveform if permitted, else simulate both
      try {
        await this.setupAudioAnalyser();
        this.startSimulatedSpeechStream(options.simulatedText);
      } catch {
        this.isSimulated = true;
      }
    }

    if (this.isSimulated) {
      this.startSimulatedSpeechStream(options.simulatedText);
    }

    this.startWaveformLoop();
    this.startElapsedTimer();
  }

  async setupAudioAnalyser() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('No getUserMedia');
    }
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.audioCtx = new AudioCtx();
    const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
    this.gainNode = this.audioCtx.createGain();
    this.gainNode.gain.value = this.whisperMode ? 2.8 : 1.0;
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 64;
    this.analyser.smoothingTimeConstant = 0.72;
    source.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
  }

  setupSpeechRecognition(SpeechRec, lang) {
    const rec = new SpeechRec();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (!this.isActive) return;
      let finalChunk = '';
      let interimChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        if (res.isFinal) {
          finalChunk += `${res[0].transcript} `;
        } else {
          interimChunk += res[0].transcript;
        }
      }
      if (finalChunk) {
        this.finalTranscript = `${this.finalTranscript} ${finalChunk}`.trim();
      }
      this.interimTranscript = interimChunk.trim();
      const combined = `${this.finalTranscript} ${this.interimTranscript}`.trim();
      this.callbacks.onInterim?.(combined, false);
    };

    rec.onerror = (event) => {
      if (!this.isActive) return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed' || event.error === 'audio-capture') {
        // Fallback smoothly to demo stream so user never hits a dead end
        this.teardownRecognitionOnly();
        this.isSimulated = true;
        this.startSimulatedSpeechStream(this.callbacks.simulatedText);
        this.callbacks.onFallbackNotice?.('Mic access unavailable — running Voice Demo stream');
      }
    };

    rec.onend = () => {
      // Restart automatically if still actively dictating (Android Chrome stops after pauses)
      if (this.isActive && !this.isSimulated) {
        try {
          rec.start();
        } catch {
          // Ignore if already stopping
        }
      }
    };

    this.recognition = rec;
    rec.start();
  }

  startSimulatedSpeechStream(preferredText) {
    const pool = FALLBACK_SAMPLES_BY_LANG[this.activeLang] || FALLBACK_SAMPLES_BY_LANG['en-US'];
    const sourceText = preferredText && preferredText.trim()
      ? preferredText.trim()
      : pool[Math.floor(Math.random() * pool.length)];
    const tokens = sourceText.split(/\s+/);
    let idx = 0;
    this.finalTranscript = '';
    this.interimTranscript = '';

    const emitNext = () => {
      if (!this.isActive) return;
      if (idx < tokens.length) {
        this.finalTranscript = `${this.finalTranscript} ${tokens[idx]}`.trim();
        idx += 1;
        this.callbacks.onInterim?.(this.finalTranscript, true);
        const delay = 145 + Math.random() * 115;
        this.simTimerId = setTimeout(emitNext, delay);
      } else {
        this.callbacks.onSimulationComplete?.(this.finalTranscript);
      }
    };

    this.simTimerId = setTimeout(emitNext, 260);
  }

  startWaveformLoop() {
    const tick = () => {
      if (!this.isActive) return;
      const bars = new Array(7).fill(6);

      if (this.analyser && this.freqData) {
        this.analyser.getByteFrequencyData(this.freqData);
        const boost = this.whisperMode ? 1.45 : 1.05;
        const binIndices = [1, 3, 5, 7, 9, 12, 15];
        for (let i = 0; i < 7; i += 1) {
          const val = (this.freqData[binIndices[i]] || 0) / 255;
          const shaped = Math.min(1, val * boost);
          bars[i] = Math.round(4 + shaped * 20);
        }
      } else {
        // Organic synthetic 7-bar envelope while voice demo streams
        const t = performance.now() / 130;
        const speakingBoost = this.interimTranscript || this.finalTranscript ? 1.0 : 0.45;
        for (let i = 0; i < 7; i += 1) {
          const wave = Math.abs(Math.sin(t + i * 0.72) * Math.cos(t * 0.43 + i * 0.35));
          bars[i] = Math.round(5 + wave * 18 * speakingBoost);
        }
      }

      this.callbacks.onWaveform?.(bars);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  startElapsedTimer() {
    const update = () => {
      if (!this.isActive) return;
      const elapsedSec = Math.floor((Date.now() - this.startTime) / 1000);
      this.callbacks.onTick?.(elapsedSec);
      if (elapsedSec >= MAX_SESSION_SECONDS) {
        this.callbacks.onAutoStop?.();
      }
    };
    update();
    this.timerId = setInterval(update, 500);
  }

  teardownRecognitionOnly() {
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
  }

  cleanup() {
    this.isActive = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.timerId) clearInterval(this.timerId);
    if (this.simTimerId) clearTimeout(this.simTimerId);
    this.rafId = null;
    this.timerId = null;
    this.simTimerId = null;

    this.teardownRecognitionOnly();

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.gainNode = null;
    this.analyser = null;
    this.freqData = null;
  }

  stop() {
    const durationSec = Math.max(1, (Date.now() - this.startTime) / 1000);
    const rawText = `${this.finalTranscript} ${this.interimTranscript}`.trim();
    this.cleanup();
    return {
      rawText,
      durationSec,
      wasSimulated: this.isSimulated
    };
  }

  cancel() {
    this.cleanup();
  }
}
