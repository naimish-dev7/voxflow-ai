/* ==========================================================================
   VoxFlow Read Aloud TTS Engine
   - Uses optional ElevenLabs API key + Voice ID stored in localStorage
   - Instant browser window.speechSynthesis fallback when offline or no key
   ========================================================================== */

export class ReadAloudEngine {
  constructor() {
    this.audio = null;
    this.objectUrl = null;
    this.activeId = null;
    this.onStateChange = null;
  }

  isPlaying(id) {
    return this.activeId !== null && (!id || this.activeId === id);
  }

  stop() {
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.src = '';
      } catch {
        // ignore
      }
      this.audio = null;
    }
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    const prev = this.activeId;
    this.activeId = null;
    if (prev !== null) this.onStateChange?.(null);
  }

  async speak(text, options = {}) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return;

    const id = options.id || 'default';
    if (this.activeId === id) {
      this.stop();
      return;
    }

    this.stop();
    this.activeId = id;
    this.onStateChange?.(id);

    const tts = options.tts || {};
    const apiKey = String(tts.elevenLabsApiKey || '').trim();
    const voiceId = String(tts.voiceId || '21m00Tcm4TlvDq8ikWAM').trim();

    if (tts.useElevenLabs && apiKey && voiceId && navigator.onLine !== false) {
      try {
        const resp = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'xi-api-key': apiKey
            },
            body: JSON.stringify({
              text: cleanText,
              model_id: 'eleven_multilingual_v2',
              voice_settings: { stability: 0.45, similarity_boost: 0.78 }
            })
          }
        );

        if (resp.ok) {
          const blob = await resp.blob();
          this.objectUrl = URL.createObjectURL(blob);
          this.audio = new Audio(this.objectUrl);
          this.audio.onended = () => {
            if (this.activeId === id) this.stop();
          };
          this.audio.onerror = () => {
            this.speakViaBrowser(cleanText, id, options.lang);
          };
          await this.audio.play();
          options.onEngine?.('elevenlabs');
          return;
        }
      } catch {
        // Fall back smoothly to SpeechSynthesis
      }
    }

    this.speakViaBrowser(cleanText, id, options.lang);
    options.onEngine?.('browser');
  }

  speakViaBrowser(text, id, lang = 'en-US') {
    if (!('speechSynthesis' in window)) {
      this.stop();
      return;
    }
    try {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang === 'hi-Latn' ? 'en-IN' : (lang || 'en-US');
      utter.rate = 1.02;
      utter.onend = () => {
        if (this.activeId === id) this.stop();
      };
      utter.onerror = () => {
        if (this.activeId === id) this.stop();
      };
      window.speechSynthesis.speak(utter);
    } catch {
      this.stop();
    }
  }
}
