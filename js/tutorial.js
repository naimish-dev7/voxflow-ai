/* ==========================================================================
   VoxFlow Interactive Character Face Tutorial Overlay ("Vox")
   - Self-contained layered inline SVG character + requestAnimationFrame physics
   - Expressive blinking eyes, micro-saccades, reactive brows, head tilt,
     and voice-synced multi-bar SVG waveform mouth
   - 4 interactive steps + "Try Live Demo" wired to FlowBubbleController
   - Strictly ZERO emojis (100% crisp inline SVGs)
   ========================================================================== */

import { CONTEXT_PILLS, QUICK_LANGUAGES } from './data.js';
import { icon } from './icons.js';
import { buildLiveCleanupPreview, polishTranscript } from './polisher.js';
import { store } from './storage.js';

const TUTORIAL_DISMISSED_KEY = 'voxflow_tutorial_dismissed_v1';

const STEP_DEMO_SPEECH = {
  0: 'hey um like let us sync on Friday I mean Saturday at 8:00 actually make that 9:30 am',
  1: {
    'en-US': 'um please turn on whisper mode I mean quiet capture for my study notes',
    'hi-IN': 'नमस्ते um मैं like कल सुबह 8:00 actually make that 9:30 बजे meeting join करूँगा',
    'hi-Latn': 'hey yaar matlab uh meeting Friday I mean Saturday ko 8:00 actually make that 9:30 pm rakhte hain'
  },
  3: 'uh quick update vox flow android overlay and my email are live on shizuku now'
};

const SVG_ICONS = {
  androidOverlay: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="3"/><path d="M8 21h8"/><path d="M12 18v3"/><circle cx="17" cy="11" r="2.2"/></svg>`,
  accessibility: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="2"/><path d="m5 9 7 1 7-1"/><path d="m9 21 3-7 3 7"/><path d="M12 10v4"/></svg>`,
  shieldCheck: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  globe: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h16.8"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/></svg>`
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function readDismissedFlag() {
  try {
    return localStorage.getItem(TUTORIAL_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDismissedFlag(dismissed) {
  try {
    if (dismissed) {
      localStorage.setItem(TUTORIAL_DISMISSED_KEY, '1');
    } else {
      localStorage.removeItem(TUTORIAL_DISMISSED_KEY);
    }
  } catch {
    // Ignore storage errors in private mode
  }
}

export class VoxTutorial {
  constructor({ bubble, ui, showToast, onComplete } = {}) {
    this.bubble = bubble || null;
    this.ui = ui || null;
    this.showToast = showToast || (() => {});
    this.onComplete = onComplete || null;

    this.step = 0;
    this.totalSteps = 4;
    this._open = false;
    this.dontShowChecked = readDismissedFlag();

    // Face physics & animation state
    this.rafId = null;
    this.lastFrameTime = 0;
    this.smoothedAmp = 0;
    this.externalAmp = 0;
    this.externalAmpUpdatedAt = 0;

    this.headTilt = 0;
    this.headTiltTarget = 0;
    this.headTiltVel = 0;

    this.gazeX = 0;
    this.gazeY = 0;
    this.gazeTargetX = 0;
    this.gazeTargetY = 0;
    this.nextSaccadeAt = 0;

    this.blinkPhase = 0; // 0 = open, >0 = closing/opening progress
    this.isBlinking = false;
    this.pendingDoubleBlink = false;
    this.nextBlinkAt = 0;

    this.demoWatching = false;
    this.onKeyDown = (e) => {
      if (e.key === 'Escape' && this._open) {
        this.close(this.dontShowChecked);
      }
    };
  }

  getOverlayEl() {
    return document.getElementById('tutorialOverlay');
  }

  isOpen() {
    return this._open;
  }

  maybeAutoOpenOnFirstVisit() {
    const dismissed = readDismissedFlag();
    const s = store.getState();
    if (!dismissed && s.onboardingDone && !this._open) {
      this.open(0);
      return true;
    }
    return false;
  }

  setVoiceAmplitude(level) {
    const num = Number(level);
    if (!Number.isFinite(num)) return;
    this.externalAmp = clamp(num, 0, 1);
    this.externalAmpUpdatedAt = performance.now();
  }

  open(startStep = 0) {
    const el = this.getOverlayEl();
    if (!el) return;

    const clampedStep = clamp(Number(startStep) || 0, 0, this.totalSteps - 1);
    if (this._open && this.step === clampedStep) {
      return;
    }

    this.step = clampedStep;
    this.dontShowChecked = readDismissedFlag();
    this._open = true;

    // Gentle step-change tilt impulse
    this.headTiltTarget = clampedStep % 2 === 0 ? -2.2 : 2.2;
    this.scheduleNextBlink(performance.now() + 900);
    this.nextSaccadeAt = performance.now() + 600;

    el.classList.remove('hidden');
    el.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', this.onKeyDown);

    this.render();
    this.startFaceLoop();
  }

  close(markDontShow = false) {
    const el = this.getOverlayEl();
    this._open = false;
    this.stopFaceLoop();
    document.removeEventListener('keydown', this.onKeyDown);

    if (markDontShow || this.dontShowChecked) {
      writeDismissedFlag(true);
      this.dontShowChecked = true;
    } else {
      writeDismissedFlag(false);
    }

    // If user closes guide mid-demo, stop simulated bubble cleanly
    if (this.demoWatching) {
      this.demoWatching = false;
      if (this.bubble?.state === 'recording') {
        this.bubble.cancelRecording?.();
      } else if (this.bubble?.state === 'processing') {
        this.bubble.cancelProcessing?.();
      }
    }

    if (el) {
      el.classList.remove('is-demo-active');
      el.classList.add('hidden');
      el.setAttribute('aria-hidden', 'true');
    }

    this.onComplete?.({ dismissed: Boolean(markDontShow || this.dontShowChecked) });
  }

  setStep(nextStep) {
    const clamped = clamp(nextStep, 0, this.totalSteps - 1);
    if (clamped === this.step) return;
    this.step = clamped;
    this.headTiltTarget = clamped % 2 === 0 ? -2.8 : 2.8;
    this.gazeTargetX = clamped === 1 ? -1.4 : clamped === 2 ? 1.4 : 0;
    this.gazeTargetY = clamped === 3 ? -0.8 : 0.4;
    this.renderStepContentOnly();
  }

  getBridgeStatusInfo() {
    let summary = null;
    try {
      summary = window.VoxFlowNative?.getStatusSummary?.() || null;
    } catch {
      summary = null;
    }

    const perms = store.getState().permissions || {};
    if (summary && typeof summary === 'object') {
      const hasOverlay = Boolean(summary.capabilities?.hasOverlayPlugin || summary.overlayPermission);
      const hasAcc = Boolean(summary.capabilities?.hasAccessibilityPlugin || summary.accessibilityPermission);
      const isNative = Boolean(summary.isNative || summary.mode === 'android-overlay');
      return {
        isNative,
        accessibilityReady: hasAcc || Boolean(perms.accessibility),
        overlayText: isNative
          ? (summary.overlayActive ? 'System Overlay Active' : hasOverlay ? 'Overlay Permission Granted' : 'Grant Overlay Permission')
          : (perms.overlay ? 'Web Overlay Sandbox Ready' : 'Overlay Paused'),
        accessibilityText: isNative
          ? (hasAcc ? 'Accessibility Auto-Type Active' : 'Enable Accessibility Service')
          : (perms.accessibility ? 'Auto-Insert + Clipboard Active' : 'Clipboard Only'),
        clipboardText: summary.lastInjectionMethod === 'clipboard'
          ? 'Last injection copied to clipboard'
          : 'Auto-Copy on Confirm Enabled'
      };
    }

    return {
      isNative: false,
      accessibilityReady: Boolean(perms.accessibility),
      overlayText: perms.overlay ? 'Web Overlay Sandbox Ready' : 'Overlay Paused',
      accessibilityText: perms.accessibility ? 'Auto-Insert + Clipboard Active' : 'Clipboard Only',
      clipboardText: 'Auto-Copy on Confirm Enabled'
    };
  }

  buildFaceSvgHtml(isWhisper) {
    return `
      <div class="tutorial-face-orb ${isWhisper ? 'is-whisper' : ''}" id="tutFaceOrb">
        <svg class="tutorial-face-svg" id="tutFaceSvg" viewBox="0 0 120 120" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="tutHeadGrad" x1="20" y1="14" x2="100" y2="108" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="var(--bg-surface-solid)"/>
              <stop offset="100%" stop-color="var(--bg-surface-muted)"/>
            </linearGradient>
            <linearGradient id="tutVisorGrad" x1="26" y1="30" x2="94" y2="90" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#17171E"/>
              <stop offset="100%" stop-color="#221E33"/>
            </linearGradient>
          </defs>

          <!-- Outer Ambient Orbit Ring -->
          <circle id="tutAuraRing" cx="60" cy="60" r="54" stroke="var(--accent-teal)" stroke-opacity="0.22" stroke-width="1.2" stroke-dasharray="6 5"/>

          <!-- Character Rig (Head Tilt + Idle Float) -->
          <g id="tutFaceRig" style="transform-origin: 60px 62px;">
            <!-- Left & Right Acoustic Ear Nodes -->
            <rect id="tutEarLeft" x="11" y="48" width="8" height="24" rx="4" fill="var(--accent-teal)" opacity="0.9"/>
            <rect id="tutEarRight" x="101" y="48" width="8" height="24" rx="4" fill="var(--accent-lilac)" opacity="0.9"/>

            <!-- Main Geometric Head Shell -->
            <rect x="18" y="20" width="84" height="80" rx="34" fill="url(#tutHeadGrad)" stroke="var(--border-strong)" stroke-width="1.6"/>
            <!-- Top Specular Highlight -->
            <path d="M36 25.5 C46 22.5, 74 22.5, 84 25.5" stroke="#FFFFFF" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>

            <!-- Dark Glass Visor Plate -->
            <rect x="26" y="33" width="68" height="54" rx="22" fill="url(#tutVisorGrad)" stroke="rgba(255,255,255,0.12)" stroke-width="1.2"/>

            <!-- Reactive Eyebrows -->
            <path id="tutBrowLeft" d="M37 44 Q43 41 49 44" stroke="#E4D7FF" stroke-width="2.2" stroke-linecap="round" style="transform-origin: 43px 43px;"/>
            <path id="tutBrowRight" d="M71 44 Q77 41 83 44" stroke="#E4D7FF" stroke-width="2.2" stroke-linecap="round" style="transform-origin: 77px 43px;"/>

            <!-- Left Eye -->
            <g id="tutEyeLeft" style="transform-origin: 43px 54px;">
              <circle cx="43" cy="54" r="5.6" fill="#FAF8F5"/>
              <circle id="tutPupilLeft" cx="43" cy="54" r="2.7" fill="#0E0E11"/>
              <circle cx="44.2" cy="52.6" r="1" fill="#FFFFFF"/>
            </g>

            <!-- Right Eye -->
            <g id="tutEyeRight" style="transform-origin: 77px 54px;">
              <circle cx="77" cy="54" r="5.6" fill="#FAF8F5"/>
              <circle id="tutPupilRight" cx="77" cy="54" r="2.7" fill="#0E0E11"/>
              <circle cx="78.2" cy="52.6" r="1" fill="#FFFFFF"/>
            </g>

            <!-- Soft Smile Baseline (fades gracefully while waveform mouth speaks) -->
            <path id="tutMouthSmile" d="M51 73 Q60 77.5 69 73" stroke="#9F91F5" stroke-width="2" stroke-linecap="round" opacity="0.65"/>

            <!-- Voice-Synced 7-Bar Harmonic Waveform Mouth -->
            <g id="tutMouthBars">
              <rect class="tut-mbar" x="40" y="71" width="3.4" height="4" rx="1.7" fill="#21B8A6"/>
              <rect class="tut-mbar" x="46" y="71" width="3.4" height="4" rx="1.7" fill="#5CE0A0"/>
              <rect class="tut-mbar" x="52" y="71" width="3.4" height="4" rx="1.7" fill="#E4D7FF"/>
              <rect class="tut-mbar" x="58.3" y="71" width="3.4" height="4" rx="1.7" fill="#FFFFFF"/>
              <rect class="tut-mbar" x="64.6" y="71" width="3.4" height="4" rx="1.7" fill="#E4D7FF"/>
              <rect class="tut-mbar" x="70.6" y="71" width="3.4" height="4" rx="1.7" fill="#5CE0A0"/>
              <rect class="tut-mbar" x="76.6" y="71" width="3.4" height="4" rx="1.7" fill="#21B8A6"/>
            </g>
          </g>
        </svg>
      </div>
      <div class="tutorial-face-status" id="tutFaceStatus">
        ${icon('mic')}
        <span id="tutFaceStatusText">${isWhisper ? 'Whisper Gain Ready' : 'Vox Ready'}</span>
      </div>
    `;
  }

  buildStepContentHtml(s) {
    const b = s.bubble;
    const activePill = CONTEXT_PILLS.find((p) => p.id === s.activeContextPill) || CONTEXT_PILLS[0];
    const primaryLang = s.languages[0] || 'en-US';

    if (this.step === 0) {
      const sampleCleanup = buildLiveCleanupPreview(
        'hey um like let us sync on Friday I mean Saturday at 9:30 am',
        { styles: s.styles, dictionary: s.dictionary }
      );
      return `
        <h2 class="tutorial-step-title">Tap Pill &amp; Speak Naturally</h2>
        <p class="tutorial-step-desc">
          Tap the floating <strong>Flow Pill</strong> (or press-and-hold) anywhere on screen. Speak unfiltered thoughts — VoxFlow strips fillers and resolves mid-sentence corrections live.
        </p>
        <div class="tutorial-step-details">
          <div class="tutorial-interactive-box">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <span class="section-label">Gesture Mode</span>
              <span class="badge badge-teal">${esc(b.interactionMode.toUpperCase())}</span>
            </div>
            <div class="tone-segmented" style="grid-template-columns: repeat(3, 1fr);">
              <button class="tone-btn ${b.interactionMode === 'tap' ? 'active' : ''}" data-tut-imode="tap">Tap</button>
              <button class="tone-btn ${b.interactionMode === 'hold' ? 'active' : ''}" data-tut-imode="hold">Hold</button>
              <button class="tone-btn ${b.interactionMode === 'both' ? 'active' : ''}" data-tut-imode="both">Both</button>
            </div>
            <div class="cleanup-live-stream" style="font-size:12.5px; padding-top:4px; border-top:1px solid var(--border-hairline);">
              ${sampleCleanup.html}
            </div>
          </div>
        </div>
      `;
    }

    if (this.step === 1) {
      const langPreview = primaryLang === 'hi-IN'
        ? 'नमस्ते, कल सुबह 9:30 बजे मीटिंग ज्वाइन करूँगा।'
        : primaryLang === 'hi-Latn'
          ? 'Hey yaar, meeting Saturday ko 9:30 pm rakhte hain.'
          : 'Quiet study note ready — Whisper Gain boosts soft speech by +2.8x.';
      return `
        <h2 class="tutorial-step-title">Whisper Mode &amp; Multilingual</h2>
        <p class="tutorial-step-desc">
          In quiet rooms, enable <strong>Whisper Mode</strong> (+2.8x GainNode boost) and switch effortlessly between English, Hindi, and Hinglish mid-workflow.
        </p>
        <div class="tutorial-step-details">
          <div class="tutorial-interactive-box">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <div style="display:flex; align-items:center; gap:6px; font-size:12.5px; font-weight:600;">
                ${icon('mic')}
                <span>Whisper Sensitivity</span>
              </div>
              <button class="mini-chip ${b.whisperMode ? 'active' : ''}" id="tutToggleWhisperBtn">
                ${b.whisperMode ? `${icon('check')}<span>Whisper +2.8x On</span>` : 'Enable Whisper'}
              </button>
            </div>
            <div class="tone-segmented" style="grid-template-columns: repeat(3, 1fr);" role="radiogroup" aria-label="Tutorial Language Switch">
              ${QUICK_LANGUAGES.map((ql) => `
                <button class="tone-btn ${primaryLang === ql.code ? 'active' : ''}" data-tut-lang="${ql.code}">
                  ${ql.code === 'en-US' ? 'EN' : ql.code === 'hi-IN' ? 'HI' : 'Hinglish'}
                </button>
              `).join('')}
            </div>
            <div style="font-size:12px; color:var(--ink-secondary); display:flex; align-items:center; gap:6px;">
              ${SVG_ICONS.globe}
              <span>${esc(langPreview)}</span>
            </div>
          </div>
        </div>
      `;
    }

    if (this.step === 2) {
      const demoOut = polishTranscript(activePill.demoSpeech, {
        styles: s.styles,
        dictionary: s.dictionary,
        snippets: s.snippets,
        category: activePill.category,
        toneOverride: activePill.tone,
        durationSec: 5
      }).polished;
      return `
        <h2 class="tutorial-step-title">Context Pills, Snippets &amp; Lexicon</h2>
        <p class="tutorial-step-desc">
          Select a context pill to tune formatting automatically, expand voice triggers like <em>“my email”</em>, and preserve custom Dictionary names.
        </p>
        <div class="tutorial-step-details">
          <div class="tutorial-interactive-box">
            <div class="context-pills-grid">
              ${CONTEXT_PILLS.map((pill) => `
                <button class="context-pill-btn ${s.activeContextPill === pill.id ? 'active' : ''}" data-tut-pill="${pill.id}">
                  <span>${esc(pill.label)}</span>
                  <span class="context-pill-dot" aria-hidden="true"></span>
                </button>
              `).join('')}
            </div>
            <div class="style-preview-box" style="margin-top:2px; font-size:12px;">
              <span class="section-label" style="display:block; margin-bottom:3px;">${esc(activePill.label)} Output</span>
              ${esc(demoOut)}
            </div>
          </div>
        </div>
      `;
    }

    const bridge = this.getBridgeStatusInfo();
    return `
      <h2 class="tutorial-step-title">Android Overlay &amp; Auto-Type</h2>
      <p class="tutorial-step-desc">
        With the Android bridge enabled, the Flow Pill floats above WhatsApp, Gmail, and Slack — typing polished text into active inputs with instant clipboard backup.
      </p>
      <div class="tutorial-step-details">
        <div class="settings-group">
          <div class="settings-row" style="padding:10px 12px;">
            <div style="display:flex; align-items:center; gap:9px; min-width:0;">
              <span style="color:var(--accent-teal); display:inline-flex; flex-shrink:0;">${SVG_ICONS.androidOverlay}</span>
              <div class="settings-row-info">
                <div class="settings-row-title" style="font-size:13px;">Floating Overlay</div>
                <div class="settings-row-sub" style="font-size:11px;">${esc(bridge.overlayText)}</div>
              </div>
            </div>
            <span class="badge ${bridge.isNative ? 'badge-teal' : 'badge-lilac'}">${bridge.isNative ? 'Native' : 'PWA'}</span>
          </div>
          <div class="settings-row" style="padding:10px 12px;">
            <div style="display:flex; align-items:center; gap:9px; min-width:0;">
              <span style="color:var(--accent-teal); display:inline-flex; flex-shrink:0;">${SVG_ICONS.accessibility}</span>
              <div class="settings-row-info">
                <div class="settings-row-title" style="font-size:13px;">Accessibility Auto-Type</div>
                <div class="settings-row-sub" style="font-size:11px;">${esc(bridge.accessibilityText)}</div>
              </div>
            </div>
            <span class="badge ${bridge.accessibilityReady ? 'badge-teal' : 'badge-muted'}">${bridge.accessibilityReady ? 'Ready' : 'Fallback'}</span>
          </div>
          <div class="settings-row" style="padding:10px 12px;">
            <div style="display:flex; align-items:center; gap:9px; min-width:0;">
              <span style="color:var(--accent-teal); display:inline-flex; flex-shrink:0;">${SVG_ICONS.shieldCheck}</span>
              <div class="settings-row-info">
                <div class="settings-row-title" style="font-size:13px;">Clipboard Fallback</div>
                <div class="settings-row-sub" style="font-size:11px;">${esc(bridge.clipboardText)}</div>
              </div>
            </div>
            <span class="badge badge-muted">Auto</span>
          </div>
        </div>
      </div>
    `;
  }

  render() {
    const el = this.getOverlayEl();
    if (!el) return;
    const s = store.getState();

    el.innerHTML = `
      <div class="tutorial-header">
        <span class="tutorial-brand-chip">
          <span class="tutorial-live-dot" aria-hidden="true"></span>
          <span>Interactive Face Guide</span>
        </span>
        <button class="icon-btn" id="tutCloseBtn" aria-label="Close Guide">
          ${icon('close')}
        </button>
      </div>

      <div class="tutorial-progress" id="tutProgress">
        ${[0, 1, 2, 3].map((i) => `
          <span class="tutorial-pip ${i < this.step ? 'active' : i === this.step ? 'current' : ''}"></span>
        `).join('')}
      </div>

      <div class="tutorial-subbar">
        <span class="section-label" id="tutStepLabel">Step ${this.step + 1} of ${this.totalSteps}</span>
        <label class="tutorial-dontshow-toggle">
          <input type="checkbox" id="tutDontShowChk" ${this.dontShowChecked ? 'checked' : ''}>
          <span>Don't show again</span>
        </label>
      </div>

      <div class="tutorial-body">
        <div class="tutorial-face-stage">
          ${this.buildFaceSvgHtml(s.bubble.whisperMode)}
        </div>

        <div class="tutorial-step-card" id="tutStepCard">
          <div class="tutorial-demo-banner" id="tutDemoBanner">
            <span>Live Demo streaming — watch cleanup &amp; pill below</span>
          </div>
          <div id="tutStepContent">${this.buildStepContentHtml(s)}</div>
        </div>
      </div>

      <div class="tutorial-footer">
        <button class="btn btn-soft btn-sm" id="tutSkipBtn">Skip</button>
        <div class="tutorial-footer-actions">
          ${this.step > 0 ? '<button class="btn btn-soft btn-sm" id="tutPrevBtn">Back</button>' : ''}
          <button class="btn btn-secondary btn-sm" id="tutDemoBtn">
            ${icon('sparkles')}
            <span>${this.demoWatching ? 'Finish' : 'Try Live Demo'}</span>
          </button>
          <button class="btn btn-primary btn-sm" id="tutNextBtn">
            ${this.step === this.totalSteps - 1 ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  renderStepContentOnly() {
    const el = this.getOverlayEl();
    if (!el) return;
    const s = store.getState();

    const progressEl = el.querySelector('#tutProgress');
    if (progressEl) {
      progressEl.innerHTML = [0, 1, 2, 3].map((i) => `
        <span class="tutorial-pip ${i < this.step ? 'active' : i === this.step ? 'current' : ''}"></span>
      `).join('');
    }
    const labelEl = el.querySelector('#tutStepLabel');
    if (labelEl) labelEl.textContent = `Step ${this.step + 1} of ${this.totalSteps}`;

    const contentEl = el.querySelector('#tutStepContent');
    if (contentEl) contentEl.innerHTML = this.buildStepContentHtml(s);

    const orbEl = el.querySelector('#tutFaceOrb');
    if (orbEl) orbEl.classList.toggle('is-whisper', Boolean(s.bubble.whisperMode));

    const footerActions = el.querySelector('.tutorial-footer-actions');
    if (footerActions) {
      footerActions.innerHTML = `
        ${this.step > 0 ? '<button class="btn btn-soft btn-sm" id="tutPrevBtn">Back</button>' : ''}
        <button class="btn btn-secondary btn-sm" id="tutDemoBtn">
          ${icon('sparkles')}
          <span>${this.demoWatching ? 'Finish' : 'Try Live Demo'}</span>
        </button>
        <button class="btn btn-primary btn-sm" id="tutNextBtn">
          ${this.step === this.totalSteps - 1 ? 'Done' : 'Next'}
        </button>
      `;
    }

    this.bindStepEvents();
  }

  bindEvents() {
    const el = this.getOverlayEl();
    if (!el) return;

    el.querySelector('#tutCloseBtn')?.addEventListener('click', () => {
      this.close(this.dontShowChecked);
    });

    el.querySelector('#tutSkipBtn')?.addEventListener('click', () => {
      this.close(true);
    });

    el.querySelector('#tutDontShowChk')?.addEventListener('change', (e) => {
      this.dontShowChecked = Boolean(e.target.checked);
      writeDismissedFlag(this.dontShowChecked);
    });

    this.bindStepEvents();
  }

  bindStepEvents() {
    const el = this.getOverlayEl();
    if (!el) return;

    el.querySelector('#tutPrevBtn')?.addEventListener('click', () => {
      this.setStep(this.step - 1);
    });

    el.querySelector('#tutNextBtn')?.addEventListener('click', () => {
      if (this.step >= this.totalSteps - 1) {
        this.close(true);
      } else {
        this.setStep(this.step + 1);
      }
    });

    el.querySelector('#tutDemoBtn')?.addEventListener('click', () => {
      this.runLiveDemo();
    });

    el.querySelectorAll('[data-tut-imode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.tutImode;
        store.update((st) => {
          st.bubble.interactionMode = mode;
        });
        this.headTiltTarget = -2.4;
        this.renderStepContentOnly();
        this.showToast(`Gesture mode: ${mode}`);
      });
    });

    el.querySelector('#tutToggleWhisperBtn')?.addEventListener('click', () => {
      const next = !store.getState().bubble.whisperMode;
      store.update((st) => {
        st.bubble.whisperMode = next;
      });
      this.headTiltTarget = next ? 3.2 : -1.5;
      this.renderStepContentOnly();
      this.showToast(next ? 'Whisper Mode enabled (+2.8x Gain)' : 'Whisper Mode off');
    });

    el.querySelectorAll('[data-tut-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.tutLang;
        store.update((st) => {
          st.languages = [code, ...st.languages.filter((c) => c !== code)];
        });
        this.headTiltTarget = 2.6;
        this.renderStepContentOnly();
        this.showToast(`Language switched: ${code}`);
      });
    });

    el.querySelectorAll('[data-tut-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pillId = btn.dataset.tutPill;
        const pill = CONTEXT_PILLS.find((p) => p.id === pillId);
        if (!pill) return;
        store.update((st) => {
          st.activeContextPill = pillId;
        });
        this.bubble?.setTargetContext?.({
          appId: 'voxflow',
          appName: pill.label,
          appColor: '#034F46',
          category: pill.category,
          demoSpeech: pill.demoSpeech
        });
        this.headTiltTarget = -2.0;
        this.renderStepContentOnly();
      });
    });
  }

  runLiveDemo() {
    if (!this.bubble) return;

    if (this.bubble.state === 'recording') {
      this.bubble.stopAndProcess();
      return;
    }

    if (this.bubble.state === 'processing') {
      return;
    }

    const s = store.getState();
    if (!s.bubble.enabled) {
      store.update((st) => {
        st.bubble.enabled = true;
      }, 'tutorial-demo-enable');
    }

    const activePill = CONTEXT_PILLS.find((p) => p.id === s.activeContextPill) || CONTEXT_PILLS[0];
    const lang = s.languages[0] || 'en-US';

    let simulatedText = activePill.demoSpeech;
    if (this.step === 0) {
      simulatedText = STEP_DEMO_SPEECH[0];
    } else if (this.step === 1) {
      simulatedText = STEP_DEMO_SPEECH[1][lang] || STEP_DEMO_SPEECH[1]['en-US'];
    } else if (this.step === 2) {
      simulatedText = activePill.demoSpeech;
    } else {
      simulatedText = STEP_DEMO_SPEECH[3];
    }

    this.bubble.setTargetContext?.({
      appId: 'voxflow',
      appName: activePill.label,
      appColor: '#034F46',
      category: activePill.category,
      demoSpeech: simulatedText
    });

    this.demoWatching = true;
    const el = this.getOverlayEl();
    el?.classList.add('is-demo-active');
    const demoBtnSpan = el?.querySelector('#tutDemoBtn span');
    if (demoBtnSpan) demoBtnSpan.textContent = 'Finish';

    this.bubble.startRecording({
      forceSimulated: true,
      simulatedText
    });
  }

  scheduleNextBlink(now) {
    this.nextBlinkAt = now + 2200 + Math.random() * 2600;
  }

  startFaceLoop() {
    this.stopFaceLoop();
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) return;

    const now = performance.now();
    this.lastFrameTime = now;
    if (!this.nextBlinkAt) this.scheduleNextBlink(now);
    if (!this.nextSaccadeAt) this.nextSaccadeAt = now + 1100;

    const stepFrame = (ts) => {
      if (!this._open) return;
      const dt = Math.min(0.05, Math.max(0.004, (ts - this.lastFrameTime) / 1000));
      this.lastFrameTime = ts;

      this.updateFaceFrame(ts, dt);
      this.rafId = requestAnimationFrame(stepFrame);
    };

    this.rafId = requestAnimationFrame(stepFrame);
  }

  stopFaceLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  sampleBubbleAmplitude(now) {
    if (now - this.externalAmpUpdatedAt < 160) {
      return this.externalAmp;
    }

    const bubbleState = this.bubble?.state;
    if (bubbleState === 'recording') {
      const bars = document.querySelectorAll('#bubbleWaveform .wf-bar');
      if (bars.length) {
        let sum = 0;
        for (let i = 0; i < bars.length; i += 1) {
          const h = parseFloat(bars[i].style.height) || 6;
          sum += clamp((h - 4) / 20, 0, 1);
        }
        return clamp(sum / bars.length, 0.08, 1);
      }
      return 0.48;
    }

    if (bubbleState === 'processing') {
      return 0.22 + 0.14 * Math.sin(now * 0.012);
    }

    return 0;
  }

  updateFaceFrame(now, dt) {
    const el = this.getOverlayEl();
    if (!el) return;

    const s = store.getState();
    const isWhisper = Boolean(s.bubble.whisperMode);
    const bubbleState = this.bubble?.state || 'idle';
    const isRecording = bubbleState === 'recording';
    const isProcessing = bubbleState === 'processing';

    // Sync demoWatching state cleanly when bubble returns to idle
    if (this.demoWatching && bubbleState === 'idle') {
      this.demoWatching = false;
      el.classList.remove('is-demo-active');
      const demoBtnSpan = el.querySelector('#tutDemoBtn span');
      if (demoBtnSpan) demoBtnSpan.textContent = 'Try Live Demo';
    }

    // 1. Voice amplitude smoothing
    const targetAmp = this.sampleBubbleAmplitude(now);
    const smoothing = 1 - Math.exp(-16 * dt);
    this.smoothedAmp += (targetAmp - this.smoothedAmp) * smoothing;

    // 2. Blink timeline (randomized interval + occasional double blink)
    if (!this.isBlinking && now >= this.nextBlinkAt) {
      this.isBlinking = true;
      this.blinkPhase = 0;
      if (!this.pendingDoubleBlink && Math.random() < 0.18) {
        this.pendingDoubleBlink = true;
      }
    }

    let eyeScaleY = 1;
    if (this.isBlinking) {
      this.blinkPhase += dt / 0.15; // 150ms crisp blink cycle
      if (this.blinkPhase >= 1) {
        this.isBlinking = false;
        this.blinkPhase = 0;
        if (this.pendingDoubleBlink) {
          this.pendingDoubleBlink = false;
          this.nextBlinkAt = now + 115;
        } else {
          this.scheduleNextBlink(now);
        }
      } else {
        const tri = this.blinkPhase < 0.5 ? this.blinkPhase * 2 : (1 - this.blinkPhase) * 2;
        eyeScaleY = Math.max(0.08, 1 - tri * 0.92);
      }
    }

    // 3. Micro-saccades
    if (now >= this.nextSaccadeAt) {
      this.nextSaccadeAt = now + 1050 + Math.random() * 1700;
      const rangeX = isRecording ? 1.5 : 2.3;
      this.gazeTargetX = (Math.random() * 2 - 1) * rangeX;
      this.gazeTargetY = isProcessing ? -1.3 : (Math.random() * 2 - 1) * 1.1;
    }
    const gazeEase = 1 - Math.exp(-12 * dt);
    this.gazeX += (this.gazeTargetX - this.gazeX) * gazeEase;
    this.gazeY += (this.gazeTargetY - this.gazeY) * gazeEase;

    // 4. Spring-damped head tilt + organic breathing float
    const breathTilt = Math.sin(now * 0.0014) * 1.3;
    const listenLean = isRecording ? -2.2 : isProcessing ? 2.4 : 0;
    const desiredTilt = this.headTiltTarget * 0.55 + breathTilt + listenLean;
    const springForce = (desiredTilt - this.headTilt) * 34;
    this.headTiltVel = (this.headTiltVel + springForce * dt) * Math.exp(-7.5 * dt);
    this.headTilt += this.headTiltVel * dt;
    const floatY = Math.sin(now * 0.0021) * 1.6;

    // Apply SVG transforms
    const rig = el.querySelector('#tutFaceRig');
    if (rig) {
      rig.setAttribute('transform', `translate(0 ${floatY.toFixed(2)}) rotate(${this.headTilt.toFixed(2)} 60 62)`);
    }

    const eyeL = el.querySelector('#tutEyeLeft');
    const eyeR = el.querySelector('#tutEyeRight');
    if (eyeL) eyeL.setAttribute('transform', `scale(1 ${eyeScaleY.toFixed(3)})`);
    if (eyeR) eyeR.setAttribute('transform', `scale(1 ${eyeScaleY.toFixed(3)})`);

    const pupilL = el.querySelector('#tutPupilLeft');
    const pupilR = el.querySelector('#tutPupilRight');
    if (pupilL) {
      pupilL.setAttribute('cx', (43 + this.gazeX).toFixed(2));
      pupilL.setAttribute('cy', (54 + this.gazeY).toFixed(2));
    }
    if (pupilR) {
      pupilR.setAttribute('cx', (77 + this.gazeX).toFixed(2));
      pupilR.setAttribute('cy', (54 + this.gazeY).toFixed(2));
    }

    // Reactive eyebrows (raised during Whisper/Listening/Multilingual, tilted on Processing)
    const browLift = isWhisper ? -2.8 : isRecording ? -1.8 : this.step === 1 ? -1.4 : 0;
    const browTilt = isProcessing ? 6 : isWhisper ? -5 : 0;
    const browL = el.querySelector('#tutBrowLeft');
    const browR = el.querySelector('#tutBrowRight');
    if (browL) browL.setAttribute('transform', `translate(0 ${browLift.toFixed(2)}) rotate(${(-browTilt).toFixed(1)})`);
    if (browR) browR.setAttribute('transform', `translate(0 ${browLift.toFixed(2)}) rotate(${browTilt.toFixed(1)})`);

    // 5. Voice-synced 7-bar SVG mouth waveform
    const mouthBars = el.querySelectorAll('.tut-mbar');
    const weights = [0.42, 0.72, 0.94, 1.0, 0.94, 0.72, 0.42];
    const activeAmp = this.smoothedAmp;
    for (let i = 0; i < mouthBars.length; i += 1) {
      const harmonic = 0.65 + 0.35 * Math.sin(now * 0.017 + i * 0.95);
      const barH = 3.2 + activeAmp * 14.5 * weights[i] * harmonic;
      const barY = 73 - barH / 2;
      mouthBars[i].setAttribute('height', barH.toFixed(2));
      mouthBars[i].setAttribute('y', barY.toFixed(2));
      mouthBars[i].setAttribute('opacity', (0.35 + activeAmp * 0.65).toFixed(2));
    }

    const smile = el.querySelector('#tutMouthSmile');
    if (smile) {
      const smileOp = clamp(0.75 - activeAmp * 1.4, 0.12, 0.75);
      smile.setAttribute('opacity', smileOp.toFixed(2));
    }

    // Acoustic ear nodes + orb halo feedback
    const earScale = 1 + activeAmp * 0.18;
    const earL = el.querySelector('#tutEarLeft');
    const earR = el.querySelector('#tutEarRight');
    if (earL) earL.setAttribute('opacity', (0.72 + activeAmp * 0.28).toFixed(2));
    if (earR) earR.setAttribute('opacity', (0.72 + activeAmp * 0.28).toFixed(2));

    const aura = el.querySelector('#tutAuraRing');
    if (aura) {
      aura.setAttribute('stroke-opacity', (0.18 + activeAmp * 0.38).toFixed(2));
      aura.setAttribute('transform', `scale(${(1 + (earScale - 1) * 0.18).toFixed(3)})`);
      aura.style.transformOrigin = '60px 60px';
    }

    const orbEl = el.querySelector('#tutFaceOrb');
    if (orbEl) {
      orbEl.classList.toggle('is-speaking', isRecording || activeAmp > 0.18);
      orbEl.classList.toggle('is-whisper', isWhisper);
    }

    const statusText = el.querySelector('#tutFaceStatusText');
    if (statusText) {
      if (isRecording) {
        statusText.textContent = isWhisper ? 'Listening (Whisper +2.8x)' : 'Listening Live';
      } else if (isProcessing) {
        statusText.textContent = 'Polishing Speech';
      } else if (isWhisper) {
        statusText.textContent = 'Whisper Gain Ready';
      } else {
        statusText.textContent = 'Vox Ready';
      }
    }
  }
}
