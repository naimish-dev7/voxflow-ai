Editorial AI voice-to-text PWA and floating dictation studio that turns natural speech into clean, structured writing.**

VoxFlow captures how you naturally speak—including mid-sentence corrections, pauses, and multilingual English, Hindi, and Hinglish phrasing—and transforms it into ready-to-send text without manual punctuation or typing.

---

## Core Features

- **Live Strikethrough Course-Correction:** Automatically removes filler words (`um`, `uh`, `like`, `matlab`) and resolves mid-sentence edits (e.g., *"meet at 5 actually 5:30 PM"* becomes *"Meet at 5:30 PM."*).
- **Floating Pill Mode:** Picture-in-Picture floating capsule (`[Cancel] [Waveform] [Confirm]`) with a mini-capsule fallback and instant clipboard auto-copy on completion.
- **Whisper Mode:** Web Audio API `GainNode` amplification boosts quiet speech so late-night or low-volume dictation stays accurate.
- **Multilingual Speech Engine:** Seamless switching across English (`en-US`), Hindi (`hi-IN`), and Hinglish (`hi-Latn`).
- **Context Modes:** One-tap formatting presets for **Flow Clean**, **Email Draft**, **Chat / WhatsApp**, and **Dev Prompt** (`camelCase`, `snake_case`, and `@file` tags).
- **Voice Snippets & Custom Dictionary:** Expand custom voice triggers into full links or templates and keep technical names spelled accurately.
- **Dual Flow Polish Engine:** Instant zero-latency offline NLP rules with optional **Gemini API** enhancement (stored locally in `localStorage`).
- **Read Aloud Playback:** Built-in text-to-speech supporting optional **ElevenLabs API** voices with automatic browser `SpeechSynthesis` fallback.
- **Installable PWA + Share Target:** Works offline, supports Android share-sheet text polishing (`/?shared=1`), and ships with dual **Install PWA** and **Download APK** entry points.

---

## Tech Stack

- **Frontend:** Vanilla HTML5, CSS3 (Warm-Cream & Deep Obsidian themes, custom inline SVGs), ES6+ JavaScript
- **Audio & Speech:** Web Speech API, Web Audio API (`GainNode`, `AnalyserNode`), SpeechSynthesis API
- **AI & Voice Integrations:** Optional Google Gemini REST API & ElevenLabs TTS API (`localStorage` keys, zero backend required)
- **Distribution:** Progressive Web App (`manifest.json`, Service Worker precaching) deployed on Vercel

---

## Run Locally
