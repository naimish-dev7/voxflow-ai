/* ==========================================================================
   VoxFlow Voice Engine
   - Android Chrome safe Web Speech API streaming (never locks mic via getUserMedia)
   - Whisper Mode low-volume boost (3.0x GainNode + highpass + compressor when !SpeechRec)
   - Speech-reactive 7-bar 60fps waveform + normalized onAmplitude(0..1) callback
   - Seamless progressive voice stream simulator fallback
   - Enforces Wispr Flow's 5-minute (300s) dictation cap
   ========================================================================== */

import { MAX_SESSION_SECONDS } from './data.js';
import { nativeBridge } from './native-bridge.js';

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

const HARDWARE_RELEASE_WAIT_MS = 80;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveRecognitionLang(code) {
  if (!code || code === 'hi-Latn') return 'en-IN';
  return code;
}

export class VoiceEngine {
  static _lastMediaReleaseAt = 0;

  constructor() {
    this.isActive = false;
    this.startTime = 0;
    this.rafId = null;
    this.timerId = null;
    this.simTimerId = null;
    this.restartTimerId = null;

    this.mediaStream = null;
    this.audioCtx = null;
    this.highpassFilter = null;
    this.gainNode = null;
    this.compressorNode = null;
    this.analyser = null;
    this.freqData = null;

    this.recognition = null;
    this.nativeSpeechDisposer = null;
    this.isNativeSpeech = false;
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.isSimulated = false;
    this.callbacks = {};
    this.whisperMode = false;
    this.activeLang = 'en-US';

    this.unrecoverableError = false;
    this.consecutiveErrorRestarts = 0;
    this.speechEnergy = 0.08;
    this.lastSpeechPulseAt = 0;
    this.lastObservedCharCount = 0;
  }

  setWhisperMode(enabled) {
    this.whisperMode = Boolean(enabled);
    if (this.gainNode && this.audioCtx) {
      this.gainNode.gain.setTargetAtTime(this.whisperMode ? 3.0 : 1.0, this.audioCtx.currentTime, 0.04);
    }
  }

  static isSpeechSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition || nativeBridge.hasNativeSpeech());
  }

  static async checkMicPermission() {
    if (nativeBridge.isNative()) {
      const checked = await nativeBridge.checkMicrophonePermission();
      if (checked.native && checked.granted) return true;
      if (checked.native) {
        const req = await nativeBridge.requestMicrophonePermission();
        if (req.granted) return true;
      }
    }
    try {
      if (navigator.permissions?.query) {
        const status = await navigator.permissions.query({ name: 'microphone' });
        if (status?.state === 'granted') return true;
        if (status?.state === 'denied') return false;
      }
    } catch {
      // Permissions API for 'microphone' is unsupported in some browsers/WebViews
    }

    if (!navigator.mediaDevices?.getUserMedia) return false;
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      return true;
    } catch {
      return false;
    } finally {
      if (stream) {
        const tracks = stream.getTracks();
        const hadLiveTrack = tracks.some((t) => t.readyState === 'live');
        tracks.forEach((t) => {
          try { t.stop(); } catch {}
        });
        if (hadLiveTrack) {
          VoiceEngine._lastMediaReleaseAt = Date.now();
          await delay(HARDWARE_RELEASE_WAIT_MS);
        }
      }
    }
  }

  async start(options = {}) {
    if (this.isActive) return;

    this.isActive = true;
    this.startTime = Date.now();
    this.finalTranscript = '';
    this.interimTranscript = '';
    this.whisperMode = options.whisperMode !== undefined ? Boolean(options.whisperMode) : this.whisperMode;
    this.activeLang = options.lang || 'en-US';
    this.callbacks = options;
    this.isSimulated = Boolean(options.forceSimulated);
    this.unrecoverableError = false;
    this.consecutiveErrorRestarts = 0;
    this.speechEnergy = 0.1;
    this.lastSpeechPulseAt = 0;
    this.lastObservedCharCount = 0;

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (this.isSimulated) {
      this.releaseAudioCaptureSync();
      this.startSimulatedSpeechStream(options.simulatedText);
    } else if (nativeBridge.hasNativeSpeech()) {
      await this.releaseAudioCapture();
      if (!this.isActive) return;
      const started = this.setupNativeSpeechRecognition(
        resolveRecognitionLang(this.activeLang),
        options.simulatedText
      );
      if (!started) {
        this.fallbackToDemoStream(
          options.simulatedText,
          'Android mic permission needed — running Voice Demo stream'
        );
      }
    } else if (SpeechRec) {
      // Never hold getUserMedia during Web Speech API (prevents Android Chrome mic lock)
      try {
        await this.releaseAudioCapture();
        if (!this.isActive) return;
        this.setupSpeechRecognition(SpeechRec, resolveRecognitionLang(this.activeLang));
      } catch {
        if (!this.isActive) return;
        this.fallbackToDemoStream(
          options.simulatedText,
          'Mic access unavailable — running Voice Demo stream'
        );
      }
    } else {
      // Browser lacks Web Speech API: only open getUserMedia + GainNode if Whisper Mode is ON
      if (this.whisperMode) {
        try {
          await this.setupAudioAnalyser();
          if (!this.isActive) {
            this.releaseAudioCaptureSync();
            return;
          }
        } catch {
          // Gracefully degrade to simulated waveform if mic unavailable
        }
      }
      this.isSimulated = true;
      this.startSimulatedSpeechStream(options.simulatedText);
    }

    if (!this.isActive) return;
    this.startWaveformLoop();
    this.startElapsedTimer();
  }

  releaseAudioCaptureSync() {
    let hadLiveTrack = false;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        if (track.readyState === 'live') hadLiveTrack = true;
        try { track.stop(); } catch {}
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.highpassFilter = null;
    this.gainNode = null;
    this.compressorNode = null;
    this.analyser = null;
    this.freqData = null;

    if (hadLiveTrack) {
      VoiceEngine._lastMediaReleaseAt = Date.now();
    }
    return hadLiveTrack;
  }

  async releaseAudioCapture() {
    let hadLiveTrack = false;
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        if (track.readyState === 'live') hadLiveTrack = true;
        try { track.stop(); } catch {}
      }
      this.mediaStream = null;
    }
    if (this.audioCtx) {
      try {
        await Promise.race([this.audioCtx.close().catch(() => {}), delay(250)]);
      } catch {
        // Ignore close errors if context already closed
      }
      this.audioCtx = null;
    }
    this.highpassFilter = null;
    this.gainNode = null;
    this.compressorNode = null;
    this.analyser = null;
    this.freqData = null;

    if (hadLiveTrack) {
      VoiceEngine._lastMediaReleaseAt = Date.now();
      await delay(HARDWARE_RELEASE_WAIT_MS);
    } else if (VoiceEngine._lastMediaReleaseAt > 0) {
      const sinceRelease = Date.now() - VoiceEngine._lastMediaReleaseAt;
      if (sinceRelease >= 0 && sinceRelease < HARDWARE_RELEASE_WAIT_MS) {
        await delay(HARDWARE_RELEASE_WAIT_MS - sinceRelease);
      }
    }
    return hadLiveTrack;
  }

  async setupAudioAnalyser() {
    if (!this.whisperMode) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('No getUserMedia');
    }

    await this.releaseAudioCapture();
    if (!this.isActive) return;

    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    if (!this.isActive) {
      this.releaseAudioCaptureSync();
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.audioCtx = new AudioCtx();
    if (this.audioCtx.state === 'suspended') {
      await Promise.race([this.audioCtx.resume().catch(() => {}), delay(250)]);
    }

    const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
    let currentNode = source;

    if (typeof this.audioCtx.createBiquadFilter === 'function') {
      this.highpassFilter = this.audioCtx.createBiquadFilter();
      this.highpassFilter.type = 'highpass';
      this.highpassFilter.frequency.value = 85;
      currentNode.connect(this.highpassFilter);
      currentNode = this.highpassFilter;
    }

    this.gainNode = this.audioCtx.createGain();
    this.gainNode.gain.value = this.whisperMode ? 3.0 : 1.0;
    currentNode.connect(this.gainNode);
    currentNode = this.gainNode;

    if (typeof this.audioCtx.createDynamicsCompressor === 'function') {
      this.compressorNode = this.audioCtx.createDynamicsCompressor();
      this.compressorNode.threshold.value = -18;
      this.compressorNode.knee.value = 18;
      this.compressorNode.ratio.value = 4;
      this.compressorNode.attack.value = 0.004;
      this.compressorNode.release.value = 0.15;
      currentNode.connect(this.compressorNode);
      currentNode = this.compressorNode;
    }

    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 64;
    this.analyser.smoothingTimeConstant = 0.72;
    currentNode.connect(this.analyser);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
  }

  boostSpeechEnergy(amount = 0.55) {
    const scaled = this.whisperMode ? Math.min(1, amount * 1.18) : amount;
    this.speechEnergy = Math.min(1, Math.max(this.speechEnergy, scaled));
    this.lastSpeechPulseAt = performance.now();
  }

  fallbackToDemoStream(preferredText, noticeMessage) {
    if (!this.isActive) return;
    this.unrecoverableError = true;
    this.teardownRecognitionOnly();
    this.releaseAudioCaptureSync();
    if (this.isSimulated && this.simTimerId) return;
    this.isSimulated = true;
    this.startSimulatedSpeechStream(preferredText ?? this.callbacks.simulatedText);
    if (noticeMessage) {
      this.callbacks.onFallbackNotice?.(noticeMessage);
    }
  }

  setupSpeechRecognition(SpeechRec, lang) {
    const rec = new SpeechRec();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      if (!this.isActive) return;
      this.consecutiveErrorRestarts = 0;
    };

    rec.onspeechstart = () => {
      if (!this.isActive) return;
      this.boostSpeechEnergy(0.5);
    };

    rec.onsoundstart = () => {
      if (!this.isActive) return;
      this.boostSpeechEnergy(0.38);
    };

    rec.onresult = (event) => {
      if (!this.isActive) return;
      this.consecutiveErrorRestarts = 0;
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

      const deltaChars = Math.max(1, Math.abs(combined.length - this.lastObservedCharCount));
      this.lastObservedCharCount = combined.length;
      this.boostSpeechEnergy(Math.min(1, 0.52 + deltaChars * 0.045));

      this.callbacks.onInterim?.(combined, false);
    };

    rec.onerror = (event) => {
      if (!this.isActive) return;
      const err = event?.error || 'unknown';

      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.fallbackToDemoStream(
          this.callbacks.simulatedText,
          'Mic access unavailable — running Voice Demo stream'
        );
        return;
      }

      if (err === 'audio-capture') {
        this.fallbackToDemoStream(
          this.callbacks.simulatedText,
          'Microphone busy or unavailable — running Voice Demo stream'
        );
        return;
      }

      if (err === 'language-not-supported') {
        this.fallbackToDemoStream(
          this.callbacks.simulatedText,
          'Language unavailable on device — running Voice Demo stream'
        );
        return;
      }

      if (err === 'no-speech') {
        // Normal silence timeout on Android Chrome; allow clean restart in onend
        return;
      }

      if (err === 'aborted' || err === 'network') {
        this.consecutiveErrorRestarts += 1;
        if (this.consecutiveErrorRestarts >= 3) {
          this.fallbackToDemoStream(
            this.callbacks.simulatedText,
            err === 'network'
              ? 'Speech service offline — running Voice Demo stream'
              : 'Speech capture interrupted — running Voice Demo stream'
          );
        }
      }
    };

    rec.onend = () => {
      if (!this.isActive || this.isSimulated || this.unrecoverableError || this.recognition !== rec) {
        return;
      }
      if (this.restartTimerId) clearTimeout(this.restartTimerId);
      this.restartTimerId = setTimeout(() => {
        this.restartTimerId = null;
        if (!this.isActive || this.isSimulated || this.unrecoverableError || this.recognition !== rec) {
          return;
        }
        try {
          rec.start();
        } catch (err) {
          if (err?.name !== 'InvalidStateError') {
            this.consecutiveErrorRestarts += 1;
            if (this.consecutiveErrorRestarts >= 3) {
              this.fallbackToDemoStream(
                this.callbacks.simulatedText,
                'Speech engine stopped — running Voice Demo stream'
              );
            }
          }
        }
      }, 120);
    };

    this.recognition = rec;
    rec.start();
  }

  startSimulatedSpeechStream(preferredText) {
    if (this.simTimerId) {
      clearTimeout(this.simTimerId);
      this.simTimerId = null;
    }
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
        const tok = tokens[idx];
        this.finalTranscript = `${this.finalTranscript} ${tok}`.trim();
        idx += 1;
        this.boostSpeechEnergy(Math.min(1, 0.56 + tok.length * 0.04));
        this.callbacks.onInterim?.(this.finalTranscript, true);
        const delayMs = 145 + Math.random() * 115;
        this.simTimerId = setTimeout(emitNext, delayMs);
      } else {
        this.callbacks.onSimulationComplete?.(this.finalTranscript);
      }
    };

    this.simTimerId = setTimeout(emitNext, 240);
  }

  startWaveformLoop() {
    const tick = () => {
      if (!this.isActive) return;
      const bars = new Array(7).fill(6);
      let amplitude = 0.08;

      if (this.analyser && this.freqData) {
        this.analyser.getByteFrequencyData(this.freqData);
        const boost = this.whisperMode ? 1.45 : 1.05;
        const binIndices = [1, 3, 5, 7, 9, 12, 15];
        let total = 0;
        for (let i = 0; i < 7; i += 1) {
          const val = (this.freqData[binIndices[i]] || 0) / 255;
          const shaped = Math.min(1, val * boost);
          total += shaped;
          bars[i] = Math.round(4 + shaped * 20);
        }
        amplitude = Number(Math.min(1, total / 7).toFixed(3));
      } else {
        // Speech-reactive 7-bar envelope driven by live SpeechRecognition tokens or simulation
        const now = performance.now();
        const t = now / 125;
        const msSinceSpeech = now - (this.lastSpeechPulseAt || 0);
        const targetFloor = this.lastSpeechPulseAt > 0 && msSinceSpeech < 340 ? 0.38 : 0.08;
        const decayRate = msSinceSpeech < 340 ? 0.05 : 0.085;
        this.speechEnergy += (targetFloor - this.speechEnergy) * decayRate;

        const whisperLift = this.whisperMode ? 1.15 : 1.0;
        const energy = Math.min(1, Math.max(0.06, this.speechEnergy * whisperLift));

        for (let i = 0; i < 7; i += 1) {
          const centerWeight = 1 - Math.abs(i - 3) * 0.13;
          const harmonic = Math.abs(
            Math.sin(t * (1.05 + i * 0.11) + i * 0.78) *
            Math.cos(t * 0.48 + i * 0.37)
          );
          const shaped = Math.min(1, energy * centerWeight * (0.45 + harmonic * 0.78));
          bars[i] = Math.round(4 + shaped * 20);
        }
        amplitude = Number(energy.toFixed(3));
      }

      this.callbacks.onWaveform?.(bars);
      this.callbacks.onAmplitude?.(amplitude);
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

  setupNativeSpeechRecognition(lang, fallbackText) {
    this.isNativeSpeech = true;
    const disposer = nativeBridge.startSpeechCapture(
      { lang, whisperMode: this.whisperMode },
      {
        onPartial: (data) => {
          if (!this.isActive || !this.isNativeSpeech) return;
          const partial = String(data?.text || '').trim();
          this.interimTranscript = partial;
          const combined = `${this.finalTranscript} ${this.interimTranscript}`.trim();
          this.boostSpeechEnergy(0.55);
          this.callbacks.onTranscript?.(combined, false);
        },
        onFinal: (data) => {
          if (!this.isActive || !this.isNativeSpeech) return;
          const segment = String(data?.text || '').trim();
          if (segment) {
            this.finalTranscript = `${this.finalTranscript} ${segment}`.trim();
          }
          this.interimTranscript = '';
          this.boostSpeechEnergy(0.65);
          this.callbacks.onTranscript?.(this.finalTranscript, true);
        },
        onRms: (data) => {
          if (!this.isActive || !this.isNativeSpeech) return;
          const rms = Number(data?.level ?? 0);
          if (Number.isFinite(rms) && rms > 0.08) {
            this.boostSpeechEnergy(Math.min(1, rms));
          }
        },
        onError: (data) => {
          if (!this.isActive || !this.isNativeSpeech) return;
          if (data?.fatal) {
            this.isNativeSpeech = false;
            this.nativeSpeechDisposer?.();
            this.nativeSpeechDisposer = null;
            this.fallbackToDemoStream(
              fallbackText,
              data?.message || 'Speech recognition unavailable — running Voice Demo stream'
            );
          }
        }
      }
    );

    if (!disposer) {
      this.isNativeSpeech = false;
      return false;
    }
    this.nativeSpeechDisposer = disposer;
    return true;
  }

  teardownRecognitionOnly() {
    if (this.restartTimerId) {
      clearTimeout(this.restartTimerId);
      this.restartTimerId = null;
    }
    if (this.nativeSpeechDisposer) {
      const dispose = this.nativeSpeechDisposer;
      this.nativeSpeechDisposer = null;
      this.isNativeSpeech = false;
      try {
        dispose();
      } catch {
        // Ignore native speech cleanup errors
      }
    }
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      try {
        rec.onstart = null;
        rec.onspeechstart = null;
        rec.onsoundstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {
        // Ignore if already stopped
      }
    }
  }

  cleanup() {
    this.isActive = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.timerId) clearInterval(this.timerId);
    if (this.simTimerId) clearTimeout(this.simTimerId);
    if (this.restartTimerId) clearTimeout(this.restartTimerId);
    this.rafId = null;
    this.timerId = null;
    this.simTimerId = null;
    this.restartTimerId = null;

    this.teardownRecognitionOnly();
    this.releaseAudioCaptureSync();
  }

  stop() {
    const durationSec = Math.max(1, (Date.now() - this.startTime) / 1000);
    const rawText = `${this.finalTranscript} ${this.interimTranscript}`.trim();
    const wasSimulated = this.isSimulated;
    this.cleanup();
    return {
      rawText,
      durationSec,
      wasSimulated
    };
  }

  cancel() {
    this.cleanup();
  }
}
