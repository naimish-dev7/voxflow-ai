/* ==========================================================================
   VoxFlow UI Renderer & Interactive View Controllers
   - Onboarding (Welcome Auth, 100+ Languages, Android Permissions, Practice)
   - Home Dashboard (Stats, Status/Repair Card, Sandbox Carousel, Timeline)
   - Dictionary (Search, Add Word + Phonetics, Auto-learned badges)
   - Snippets (Voice Triggers w/ 60-char Android limit)
   - Style (4 App Categories x 4 Tones + Live Preview)
   - Notes (Voice Memos & Meeting Summaries + Interactive Action Items)
   - Android App Sandbox Simulator (WhatsApp, Slack, Gmail, Search, Keep)
   - Bottom Sheets (Settings, Language Picker, Repair Flow Bubble, Account)
   ========================================================================== */

import {
  APK_RELEASE_INFO,
  BUBBLE_SIZE_STOPS,
  CONTEXT_PILLS,
  LANGUAGES_CATALOG,
  MAX_SNIPPET_TRIGGER_LEN,
  PRACTICE_PROMPTS,
  QUICK_LANGUAGES,
  SANDBOX_APPS,
  STYLE_CATEGORIES,
  STYLE_TONES
} from './data.js';
import { icon } from './icons.js';
import { nativeBridge } from './native-bridge.js';
import { buildLiveCleanupPreview, polishTranscript } from './polisher.js';
import { store } from './storage.js';
import { ReadAloudEngine } from './tts.js';
import { VoxTutorial } from './tutorial.js';
import { VoiceEngine } from './voice.js';

const FACE_GUIDE_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2"/></svg>`;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateGroup(ts) {
  const d = new Date(ts);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfItem = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfItem) / 86400000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return 'Earlier this week';
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function getToneLabel(toneId) {
  if (toneId === 'dev') return 'Dev Prompt';
  return STYLE_TONES.find((t) => t.id === toneId)?.label || 'Casual';
}

export class VoxUI {
  constructor(bubbleController, showToast) {
    this.bubble = bubbleController;
    this.showToast = showToast;
    this.noteVoice = new VoiceEngine();
    this.tts = new ReadAloudEngine();
    this.tts.onStateChange = () => {
      const s = store.getState();
      this.renderHome(s);
      this.renderNotes(s);
    };

    this.filters = {
      transcriptQuery: '',
      dictionaryQuery: '',
      snippetQuery: '',
      notesFilter: 'all',
      notesQuery: ''
    };

    this.expandedRawIds = new Set();
    this.openSandboxApp = null;
    this.sandboxMessages = {};
    this.practicePromptIdx = 0;
    this.renderedOnboardingStep = null;
    this.isRecordingNote = false;
    this.noteLiveText = '';
    this.liveCleanupState = null;
    this.deferredInstallPrompt = null;
    this.tutorial = null;
    this.lastActiveTab = null;

    this.sheetBackdrop = document.getElementById('sheetBackdrop');
    this.sheetTitle = document.getElementById('sheetTitle');
    this.sheetBody = document.getElementById('sheetBody');
    this.sandboxOverlay = document.getElementById('sandboxOverlay');
    this.onboardingOverlay = document.getElementById('onboardingOverlay');

    this.bindChrome();
  }

  setTutorial(tutorial) {
    this.tutorial = tutorial;
  }

  ensureTutorial() {
    if (!this.tutorial) {
      this.tutorial = new VoxTutorial({
        bubble: this.bubble,
        ui: this,
        showToast: this.showToast
      });
    }
    return this.tutorial;
  }

  bindChrome() {
    document.getElementById('closeSheetBtn').addEventListener('click', () => this.closeSheet());
    this.sheetBackdrop.addEventListener('click', (e) => {
      if (e.target === this.sheetBackdrop) this.closeSheet();
    });
    const openGuideBtn = document.getElementById('openGuideBtn');
    if (openGuideBtn && !openGuideBtn.dataset.guideBound) {
      openGuideBtn.dataset.guideBound = 'true';
      openGuideBtn.addEventListener('click', () => {
        const tut = this.ensureTutorial();
        if (!tut.isOpen()) tut.open(0);
      });
    }
  }

  renderAll(reason = 'update') {
    const s = store.getState();
    this.applyTheme(s.theme);
    this.updateTopBar(s);
    this.updateBottomNav(s.activeTab);

    this.renderHome(s);
    this.renderDictionary(s);
    this.renderSnippets(s);
    this.renderStyle(s);
    this.renderNotes(s);

    if (!s.onboardingDone) {
      if (reason === 'onboarding-lang') {
        const nextBtn = this.onboardingOverlay.querySelector('#onbNextBtn');
        if (nextBtn) nextBtn.textContent = `Continue (${s.languages.length} selected)`;
      } else if (
        (reason === 'dictation-committed' || reason === 'dictation-undone') &&
        this.renderedOnboardingStep === 3
      ) {
        // Keep active practice textarea value intact while user dictates
      } else {
        this.renderOnboarding(s);
      }
    } else {
      this.renderedOnboardingStep = null;
      this.onboardingOverlay.classList.add('hidden');
      this.onboardingOverlay.setAttribute('aria-hidden', 'true');
    }
  }

  updateLiveMetrics({ liveWpm }) {
    const wpmEl = document.getElementById('statWpmVal');
    const multEl = document.getElementById('statWpmMult');
    if (wpmEl && liveWpm) {
      wpmEl.textContent = String(liveWpm);
    }
    if (multEl && liveWpm) {
      multEl.textContent = `${(liveWpm / 40).toFixed(1)}× typing`;
    }
  }

  setDeferredInstallPrompt(promptEvent) {
    this.deferredInstallPrompt = promptEvent;
  }

  updateLiveCleanupCard(live, rawText) {
    this.liveCleanupState = rawText ? { ...live, rawText } : null;
    const streamEl = document.getElementById('homeCleanupStream');
    const statsEl = document.getElementById('homeCleanupStats');
    if (streamEl && live?.html) {
      streamEl.innerHTML = live.html;
    }
    if (statsEl && live) {
      const total = (live.removedFillersCount || 0) + (live.rephrasesFixedCount || 0);
      statsEl.textContent = `${total} live edit${total === 1 ? '' : 's'}`;
    }
  }

  applyTheme(themeMode) {
    let resolved = themeMode;
    if (themeMode === 'system') {
      resolved = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.dataset.theme = resolved;
    const meta = document.getElementById('metaThemeColor');
    if (meta) {
      meta.setAttribute('content', resolved === 'dark' ? '#0E0E11' : '#FAF8F5');
    }
    const themeBtn = document.getElementById('themeToggleBtn');
    if (themeBtn) {
      themeBtn.innerHTML = resolved === 'dark' ? icon('sun') : icon('moon');
      themeBtn.setAttribute('title', resolved === 'dark' ? 'Switch to Warm-Cream Light' : 'Switch to Deep Obsidian Dark');
    }
  }

  updateTopBar(s) {
    const pill = document.getElementById('planStatusPill');
    const pillText = document.getElementById('planPillText');
    const syncDot = document.getElementById('syncDot');

    if (s.user.plan === 'pro') {
      pill.classList.add('is-pro');
      pillText.textContent = 'Flow Pro';
    } else {
      pill.classList.remove('is-pro');
      pillText.textContent = `${s.user.weeklyWordsUsed}/${s.user.weeklyWordLimit}w`;
    }

    syncDot.classList.toggle('is-warning', Boolean(s.bubble.needsRepair));
  }

  updateBottomNav(activeTab) {
    const tabChanged = this.lastActiveTab !== activeTab;
    this.lastActiveTab = activeTab;

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === activeTab);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      const isActive = panel.id === `tab-${activeTab}`;
      panel.classList.toggle('active', isActive);
      if (isActive && tabChanged) {
        panel.classList.remove('is-entering');
        void panel.offsetWidth;
        panel.classList.add('is-entering');
        clearTimeout(panel._kineticTimer);
        panel._kineticTimer = setTimeout(() => {
          panel.classList.remove('is-entering');
        }, 650);
      }
    });
  }

  /* ------------------------------------------------------------------------
     1. HOME TAB
     ------------------------------------------------------------------------ */
  renderHome(s) {
    const container = document.getElementById('tab-home');
    const timeSavedHrs = Math.max(0.1, (s.user.totalWords / 38 - s.user.totalWords / Math.max(90, s.user.avgWpm)) / 60).toFixed(1);

    const repairOrActiveBanner = s.bubble.needsRepair
      ? `
        <div class="status-banner is-warning">
          <div class="status-banner-left">
            <div class="status-badge-icon">${icon('alertTriangle')}</div>
            <div style="min-width:0;">
              <div class="status-banner-title">Flow Bubble needs repair</div>
              <div class="status-banner-sub">Accessibility bridge paused — tap to reconnect</div>
            </div>
          </div>
          <button class="btn btn-primary btn-sm" data-action="open-repair">Repair</button>
        </div>`
      : `
        <div class="status-banner is-active">
          <div class="status-banner-left">
            <div class="status-badge-icon" aria-hidden="true">${icon('mic')}</div>
            <div style="min-width:0;">
              <div class="status-banner-title">${s.bubble.enabled ? 'Flow Pill active' : 'Flow Pill paused'}</div>
              <div class="status-banner-sub">${s.bubble.size}× scale • ${s.bubble.shrinkIdle ? '5s idle shrink' : 'Full size'} • ${s.languages[0]}</div>
            </div>
          </div>
          <label class="switch" aria-label="Toggle Flow Pill">
            <input type="checkbox" ${s.bubble.enabled ? 'checked' : ''} data-action="toggle-bubble-enabled">
            <span class="switch-track"></span>
          </label>
        </div>`;

    const latestTranscript = s.transcripts[0];
    const cleanupSource = this.liveCleanupState
      ? this.liveCleanupState
      : latestTranscript
        ? buildLiveCleanupPreview(latestTranscript.raw, { styles: s.styles, dictionary: s.dictionary })
        : buildLiveCleanupPreview('hey uh team let us meet on wednesday wait no thursday at 3 30 pm', { styles: s.styles, dictionary: s.dictionary });
    const cleanupTotal = (cleanupSource.removedFillersCount || 0) + (cleanupSource.rephrasesFixedCount || 0);

    const sandboxCarousel = SANDBOX_APPS.map((app) => `
      <button class="sandbox-app-chip" data-open-sandbox="${app.id}">
        <div class="sandbox-app-icon" style="background:${app.color};">${icon(app.iconKey)}</div>
        <div class="sandbox-app-meta">
          <div class="sandbox-app-name">${esc(app.name)}</div>
          <div class="sandbox-app-tone">${esc(getToneLabel(s.styles[app.category]))}</div>
        </div>
      </button>
    `).join('');

    const q = this.filters.transcriptQuery.trim().toLowerCase();
    const filtered = s.transcripts.filter((t) =>
      !q ||
      t.polished.toLowerCase().includes(q) ||
      t.raw.toLowerCase().includes(q) ||
      t.appName.toLowerCase().includes(q)
    );

    const groups = new Map();
    for (const item of filtered) {
      const label = formatDateGroup(item.createdAt);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(item);
    }

    const timelineHtml = groups.size
      ? Array.from(groups.entries()).map(([groupLabel, items]) => `
          <div class="date-group-header">
            <span class="section-label">${groupLabel}</span>
            <span style="font-size:11.5px; color:var(--ink-muted);">${items.length} dictation${items.length > 1 ? 's' : ''}</span>
          </div>
          <div class="transcript-list">
            ${items.map((item) => {
              const showRaw = this.expandedRawIds.has(item.id);
              return `
                <article class="transcript-card">
                  <div class="transcript-meta">
                    <span class="transcript-app-tag">
                      <span class="transcript-app-dot" style="background:${item.appColor || '#034F46'};"></span>
                      ${esc(item.appName)} • ${esc(getToneLabel(item.tone))}
                    </span>
                    <span class="transcript-stats tabular-nums">
                      ${formatTime(item.createdAt)} • ${item.wpm} WPM
                    </span>
                  </div>
                  <div class="transcript-body">${esc(item.polished)}</div>
                  ${showRaw ? `
                    <div class="transcript-raw-box">
                      <span class="transcript-raw-label">Live Strikethrough Cleanup Diff</span>
                      ${item.cleanupHtml || buildLiveCleanupPreview(item.raw, { styles: s.styles, dictionary: s.dictionary }).html}
                    </div>` : ''}
                  <div class="transcript-actions">
                    <div class="action-chip-group">
                      <button class="mini-chip" data-copy-transcript="${item.id}">${icon('copy')}<span>Copy</span></button>
                      <button class="mini-chip ${this.tts.isPlaying(item.id) ? 'active' : ''}" data-speak-transcript="${item.id}">
                        ${this.tts.isPlaying(item.id) ? `${icon('stopSquare')}<span>Stop</span>` : `${icon('volume')}<span>Read</span>`}
                      </button>
                      <button class="mini-chip ${showRaw ? 'active' : ''}" data-toggle-raw="${item.id}">
                        ${icon('wand')}<span>${showRaw ? 'Hide diff' : 'Inspect diff'}</span>
                      </button>
                      <button class="mini-chip" data-save-snippet-from="${item.id}">${icon('plus')}<span>Snippet</span></button>
                    </div>
                    <button class="mini-chip" data-delete-transcript="${item.id}" aria-label="Delete transcript" style="color:var(--accent-coral);">${icon('trash')}</button>
                  </div>
                </article>`;
            }).join('')}
          </div>
        `).join('')
      : `<div class="card-muted" style="text-align:center; padding:28px 18px;">
           <div class="editorial-title" style="font-size:22px; margin-bottom:6px;">No transcripts yet</div>
           <p style="font-size:13px; color:var(--ink-secondary);">Tap the floating Flow Bubble or launch an Android app above to start dictating.</p>
         </div>`;

    container.innerHTML = `
      <div class="hero-header kinetic-stagger" style="--stagger-i:0;">
        <div>
          <span class="section-label">Voice in Motion</span>
          <h1>Good day, ${esc(s.user.name)}</h1>
        </div>
        <button class="btn btn-soft btn-sm" data-action="quick-demo-dictate">
          ${icon('sparkles')}<span>Demo Dictate</span>
        </button>
      </div>

      <!-- Dual-Action Hero Buttons: Install PWA & Download APK -->
      <div class="dual-actions-row kinetic-stagger" style="--stagger-i:1;">
        <button class="dual-action-btn is-pwa" id="heroInstallPwaBtn">
          ${icon('installPwa')}
          <span>Install PWA</span>
        </button>
        <button class="dual-action-btn is-apk" id="heroDownloadApkBtn">
          ${icon('androidApk')}
          <span>Download APK</span>
        </button>
      </div>

      <div class="stats-grid tabular-nums kinetic-stagger" style="--stagger-i:2;">
        <div class="stat-card">
          <span class="stat-label">Streak</span>
          <span class="stat-value">${s.user.streakDays}d</span>
          <span class="stat-delta">Active daily</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Speed</span>
          <span class="stat-value" id="statWpmVal">${s.user.avgWpm}</span>
          <span class="stat-delta" id="statWpmMult">${(s.user.avgWpm / 40).toFixed(1)}× typing</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Words</span>
          <span class="stat-value">${s.user.totalWords >= 1000 ? `${(s.user.totalWords / 1000).toFixed(1)}k` : s.user.totalWords}</span>
          <span class="stat-delta" id="statSavedVal">~${timeSavedHrs}h saved</span>
        </div>
      </div>

      ${repairOrActiveBanner}

      <!-- 1-Tap Context Pills & Dictation Engine Bar -->
      <div class="card kinetic-stagger" style="--stagger-i:3; padding:12px 14px; margin-bottom:14px; display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
          <span class="section-label">1-Tap Context Pills</span>
          <div style="display:flex; align-items:center; gap:6px;">
            <button class="mini-chip ${s.bubble.whisperMode ? 'active' : ''}" id="homeWhisperBtn">
              ${icon('mic')}<span>Whisper ${s.bubble.whisperMode ? '+Gain' : 'Off'}</span>
            </button>
            <button class="mini-chip ${(this.bubble?.nativeOverlayActive || this.bubble?.pipWindow || this.bubble?.isMiniCapsule) ? 'active' : ''}" id="homeFloatPillBtn">
              ${icon('pip')}<span>${this.bubble?.nativeOverlayActive ? 'Overlay Active' : 'Float Pill'}</span>
            </button>
          </div>
        </div>
        <div class="context-pills-grid" role="radiogroup" aria-label="Context Mode Pills">
          ${CONTEXT_PILLS.map((pill) => `
            <button class="context-pill-btn ${s.activeContextPill === pill.id ? 'active' : ''}" data-context-pill="${pill.id}">
              <span>${esc(pill.label)}</span>
              <span class="context-pill-dot" aria-hidden="true"></span>
            </button>
          `).join('')}
        </div>
        <div class="tone-segmented" style="grid-template-columns: repeat(3, 1fr);" role="radiogroup" aria-label="Primary Dictation Language">
          ${QUICK_LANGUAGES.map((ql) => `
            <button class="tone-btn ${s.languages[0] === ql.code ? 'active' : ''}" data-quick-lang="${ql.code}">
              ${esc(ql.label)}
            </button>
          `).join('')}
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap; font-size:11.5px; color:var(--ink-muted);">
          <span>${s.ai?.useGemini && s.ai?.geminiApiKey ? 'Gemini + Offline Polish' : 'Offline Flow Polish'}</span>
          <div style="display:flex; gap:6px;">
            <button class="mini-chip" id="homeDictDrawerBtn">${icon('book')}<span>Dictionary</span></button>
            <button class="mini-chip" id="homeConfigAiBtn">${icon('key')}<span>${(s.ai?.geminiApiKey || s.tts?.elevenLabsApiKey) ? 'API Keys Set' : 'API Keys'}</span></button>
          </div>
        </div>
      </div>

      <!-- Live Strikethrough Cleanup Preview Card -->
      <div class="cleanup-live-card kinetic-stagger" style="--stagger-i:4;">
        <div class="cleanup-live-head">
          <span class="cleanup-live-title">${icon('wand')}<span>Live Strikethrough Cleanup</span></span>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="cleanup-live-stats" id="homeCleanupStats">${cleanupTotal} live edit${cleanupTotal === 1 ? '' : 's'}</span>
            ${latestTranscript ? `
              <button class="mini-chip ${this.tts.isPlaying('latest') ? 'active' : ''}" id="homeReadLatestBtn" aria-label="Read aloud">
                ${this.tts.isPlaying('latest') ? `${icon('stopSquare')}<span>Stop</span>` : `${icon('volume')}<span>Read</span>`}
              </button>` : ''}
          </div>
        </div>
        <div class="cleanup-live-stream" id="homeCleanupStream">${cleanupSource.html}</div>
      </div>

      <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
        <span class="section-label">Try Flow Across Apps</span>
        <span style="font-size:11.5px; color:var(--ink-muted);">Live Overlay Sandbox</span>
      </div>
      <div class="sandbox-strip">${sandboxCarousel}</div>

      <div class="search-bar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input type="search" data-search-field="true" id="homeTranscriptSearch" value="${esc(this.filters.transcriptQuery)}" placeholder="Search transcript history...">
      </div>

      ${timelineHtml}
    `;

    this.bindHomeEvents(container);
  }

  bindHomeEvents(container) {
    const search = container.querySelector('#homeTranscriptSearch');
    search?.addEventListener('input', (e) => {
      this.filters.transcriptQuery = e.target.value;
      const pos = e.target.selectionStart;
      this.renderHome(store.getState());
      const next = document.getElementById('homeTranscriptSearch');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });

    container.querySelector('#heroInstallPwaBtn')?.addEventListener('click', (e) => this.triggerInstallPwa(e));
    container.querySelector('#heroDownloadApkBtn')?.addEventListener('click', () => this.openApkDownloadSheet());
    container.querySelector('#homeFloatPillBtn')?.addEventListener('click', () => this.bubble.toggleFloatPill());
    container.querySelector('#homeDictDrawerBtn')?.addEventListener('click', () => this.openDictionaryDrawer());
    container.querySelector('#homeConfigAiBtn')?.addEventListener('click', () => this.openSettingsSheet());
    container.querySelector('#homeReadLatestBtn')?.addEventListener('click', () => {
      const latest = store.getState().transcripts[0];
      if (!latest) return;
      const st = store.getState();
      this.tts.speak(latest.polished, {
        id: 'latest',
        tts: st.tts,
        lang: st.languages[0],
        onEngine: (eng) => this.showToast(eng === 'elevenlabs' ? 'Reading via ElevenLabs' : 'Reading aloud', { iconName: 'volume' })
      });
    });
    container.querySelectorAll('[data-context-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pillId = btn.dataset.contextPill;
        const pill = CONTEXT_PILLS.find((p) => p.id === pillId);
        if (!pill) return;
        store.update((st) => { st.activeContextPill = pillId; });
        this.bubble.setTargetContext({
          appId: 'voxflow',
          appName: pill.label,
          appColor: '#034F46',
          category: pill.category,
          demoSpeech: pill.demoSpeech
        });
        this.showToast(`Context: ${pill.label} (${pill.desc})`, { iconName: 'sparkles' });
      });
    });
    container.querySelector('#homeWhisperBtn')?.addEventListener('click', () => {
      const nextVal = !store.getState().bubble.whisperMode;
      store.update((st) => { st.bubble.whisperMode = nextVal; });
      this.showToast(nextVal ? 'Whisper Mode enabled (+2.8x GainNode boost)' : 'Whisper Mode off');
    });
    container.querySelectorAll('[data-quick-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.quickLang;
        store.update((st) => {
          st.languages = [code, ...st.languages.filter((c) => c !== code)];
        });
        this.showToast(`Dictation language: ${btn.textContent.trim()}`);
      });
    });

    container.querySelector('[data-action="toggle-bubble-enabled"]')?.addEventListener('change', (e) => {
      store.update((s) => {
        s.bubble.enabled = e.target.checked;
      }, 'bubble-enabled');
      this.showToast(e.target.checked ? 'Flow Bubble enabled across apps' : 'Flow Bubble hidden');
    });

    container.querySelector('[data-action="open-repair"]')?.addEventListener('click', () => this.openRepairSheet());
    container.querySelector('[data-action="quick-demo-dictate"]')?.addEventListener('click', () => {
      const st = store.getState();
      const pill = CONTEXT_PILLS.find((p) => p.id === st.activeContextPill) || CONTEXT_PILLS[0];
      this.bubble.setTargetContext({
        appId: 'voxflow',
        appName: pill.label,
        appColor: '#034F46',
        category: pill.category,
        demoSpeech: pill.demoSpeech
      });
      this.bubble.startRecording({ forceSimulated: true, simulatedText: pill.demoSpeech });
    });

    container.querySelectorAll('[data-open-sandbox]').forEach((btn) => {
      btn.addEventListener('click', () => this.openSandbox(btn.dataset.openSandbox));
    });

    container.querySelectorAll('[data-copy-transcript]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = store.getState().transcripts.find((t) => t.id === btn.dataset.copyTranscript);
        if (item) {
          navigator.clipboard?.writeText(item.polished).catch(() => {});
          this.showToast('Copied polished transcript', { iconName: 'copy' });
        }
      });
    });

    container.querySelectorAll('[data-speak-transcript]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = store.getState().transcripts.find((t) => t.id === btn.dataset.speakTranscript);
        if (!item) return;
        const st = store.getState();
        this.tts.speak(item.polished, {
          id: item.id,
          tts: st.tts,
          lang: st.languages[0],
          onEngine: (eng) => this.showToast(eng === 'elevenlabs' ? 'Playing ElevenLabs voice' : 'Reading aloud', { iconName: 'volume' })
        });
      });
    });

    container.querySelectorAll('[data-toggle-raw]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.toggleRaw;
        if (this.expandedRawIds.has(id)) this.expandedRawIds.delete(id);
        else this.expandedRawIds.add(id);
        this.renderHome(store.getState());
      });
    });

    container.querySelectorAll('[data-save-snippet-from]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = store.getState().transcripts.find((t) => t.id === btn.dataset.saveSnippetFrom);
        if (item) this.openAddSnippetSheet(item.polished);
      });
    });

    container.querySelectorAll('[data-delete-transcript]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteTranscript;
        store.update((s) => {
          s.transcripts = s.transcripts.filter((t) => t.id !== id);
        }, 'delete-transcript');
        this.showToast('Transcript deleted');
      });
    });
  }

  /* ------------------------------------------------------------------------
     2. DICTIONARY TAB
     ------------------------------------------------------------------------ */
  renderDictionary(s) {
    const container = document.getElementById('tab-dictionary');
    const q = this.filters.dictionaryQuery.trim().toLowerCase();
    const list = s.dictionary.filter((d) =>
      !q || d.term.toLowerCase().includes(q) || (d.phonetic || '').toLowerCase().includes(q)
    );

    container.innerHTML = `
      <div class="hero-header kinetic-stagger" style="--stagger-i:0;">
        <div>
          <span class="section-label">Custom Vocabulary</span>
          <h1>Dictionary</h1>
          <p class="hero-subtitle">Names, jargon &amp; acronyms spelled your way across all devices.</p>
        </div>
        <button class="btn btn-primary btn-sm" id="openAddWordBtn">${icon('plus')}<span>Add Word</span></button>
      </div>

      <div class="search-bar kinetic-stagger" style="--stagger-i:1;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input type="search" data-search-field="true" id="dictSearchInput" value="${esc(this.filters.dictionaryQuery)}" placeholder="Filter ${s.dictionary.length} custom terms...">
      </div>

      <div class="list-stack kinetic-stagger" style="--stagger-i:2;">
        ${list.length ? list.map((entry) => `
          <div class="dict-card">
            <div class="dict-row">
              <div>
                <div class="dict-word">${esc(entry.term)}</div>
                <div class="dict-hint">
                  ${entry.phonetic ? `Sounds like “${esc(entry.phonetic)}” • ` : ''}${entry.uses || 0} matches
                </div>
              </div>
              <div style="display:flex; align-items:center; gap:8px;">
                <span class="badge ${entry.source === 'auto' ? 'badge-lilac' : 'badge-teal'}">
                  ${entry.source === 'auto' ? 'Auto-learned' : 'Manual'}
                </span>
                <button class="mini-chip" data-edit-word="${entry.id}" aria-label="Edit word">${icon('edit')}</button>
                <button class="mini-chip" data-delete-word="${entry.id}" aria-label="Remove word" style="color:var(--accent-coral);">${icon('close')}</button>
              </div>
            </div>
          </div>
        `).join('') : `
          <div class="card-muted" style="text-align:center; padding:24px;">
            No vocabulary matches “${esc(q)}”.
          </div>`}
      </div>
    `;

    container.querySelector('#openAddWordBtn').addEventListener('click', () => this.openAddWordSheet());
    const search = container.querySelector('#dictSearchInput');
    search?.addEventListener('input', (e) => {
      this.filters.dictionaryQuery = e.target.value;
      const pos = e.target.selectionStart;
      this.renderDictionary(store.getState());
      const next = document.getElementById('dictSearchInput');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });

    container.querySelectorAll('[data-edit-word]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = store.getState().dictionary.find((d) => d.id === btn.dataset.editWord);
        if (entry) this.openAddWordSheet(entry);
      });
    });

    container.querySelectorAll('[data-delete-word]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteWord;
        store.update((st) => {
          st.dictionary = st.dictionary.filter((d) => d.id !== id);
        });
        this.showToast('Removed from Dictionary');
      });
    });
  }

  /* ------------------------------------------------------------------------
     3. SNIPPETS TAB (60-Character Android Trigger Limit)
     ------------------------------------------------------------------------ */
  renderSnippets(s) {
    const container = document.getElementById('tab-snippets');
    const q = this.filters.snippetQuery.trim().toLowerCase();
    const list = s.snippets.filter((sn) =>
      !q || sn.trigger.toLowerCase().includes(q) || sn.expansion.toLowerCase().includes(q)
    );

    container.innerHTML = `
      <div class="hero-header kinetic-stagger" style="--stagger-i:0;">
        <div>
          <span class="section-label">Voice Shortcuts</span>
          <h1>Snippets</h1>
          <p class="hero-subtitle">Speak a short trigger (max 60 chars) to expand full templates.</p>
        </div>
        <button class="btn btn-primary btn-sm" id="openAddSnippetBtn">${icon('plus')}<span>New</span></button>
      </div>

      <div class="search-bar kinetic-stagger" style="--stagger-i:1;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input type="search" data-search-field="true" id="snippetSearchInput" value="${esc(this.filters.snippetQuery)}" placeholder="Search spoken triggers or expansions...">
      </div>

      <div class="list-stack kinetic-stagger" style="--stagger-i:2;">
        ${list.length ? list.map((sn) => `
          <div class="snippet-card">
            <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px;">
              <span class="snippet-trigger">“${esc(sn.trigger)}”</span>
              <span class="badge badge-muted">${sn.uses || 0} uses</span>
            </div>
            <div class="snippet-expansion">${esc(sn.expansion)}</div>
            <div class="transcript-actions">
              <div class="action-chip-group">
                <button class="mini-chip" data-copy-snippet="${sn.id}">${icon('copy')}<span>Copy text</span></button>
                <button class="mini-chip" data-test-snippet="${sn.id}">${icon('sparkles')}<span>Try voice</span></button>
                <button class="mini-chip" data-edit-snippet="${sn.id}" aria-label="Edit snippet">${icon('edit')}</button>
              </div>
              <button class="mini-chip" data-delete-snippet="${sn.id}" aria-label="Delete snippet" style="color:var(--accent-coral);">${icon('trash')}</button>
            </div>
          </div>
        `).join('') : `
          <div class="card-muted" style="text-align:center; padding:24px;">
            No snippets found.
          </div>`}
      </div>
    `;

    container.querySelector('#openAddSnippetBtn').addEventListener('click', () => this.openAddSnippetSheet());
    const search = container.querySelector('#snippetSearchInput');
    search?.addEventListener('input', (e) => {
      this.filters.snippetQuery = e.target.value;
      const pos = e.target.selectionStart;
      this.renderSnippets(store.getState());
      const next = document.getElementById('snippetSearchInput');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });

    container.querySelectorAll('[data-copy-snippet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sn = store.getState().snippets.find((x) => x.id === btn.dataset.copySnippet);
        if (sn) {
          navigator.clipboard?.writeText(sn.expansion).catch(() => {});
          this.showToast('Snippet expansion copied');
        }
      });
    });

    container.querySelectorAll('[data-test-snippet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sn = store.getState().snippets.find((x) => x.id === btn.dataset.testSnippet);
        if (!sn) return;
        this.bubble.setTargetContext({ appId: 'voxflow', appName: 'Snippet Test', appColor: '#034F46', category: 'other' });
        this.bubble.startRecording({ forceSimulated: true, simulatedText: sn.trigger });
      });
    });

    container.querySelectorAll('[data-edit-snippet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sn = store.getState().snippets.find((x) => x.id === btn.dataset.editSnippet);
        if (sn) this.openAddSnippetSheet(sn.expansion, sn);
      });
    });

    container.querySelectorAll('[data-delete-snippet]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteSnippet;
        store.update((st) => {
          st.snippets = st.snippets.filter((x) => x.id !== id);
        });
        this.showToast('Snippet deleted');
      });
    });
  }

  /* ------------------------------------------------------------------------
     4. STYLE TAB (4 App Categories x 4 Wispr Flow Tones + Live Preview)
     ------------------------------------------------------------------------ */
  renderStyle(s) {
    const container = document.getElementById('tab-style');

    const categoriesHtml = STYLE_CATEGORIES.map((cat, idx) => {
      const activeTone = s.styles[cat.id];
      const preview = polishTranscript(cat.sampleRaw, {
        styles: s.styles,
        dictionary: s.dictionary,
        snippets: s.snippets,
        category: cat.id,
        durationSec: 5
      }).polished;

      return `
        <div class="style-card kinetic-stagger" style="--stagger-i:${idx + 1};">
          <div class="style-card-header">
            <div>
              <div class="style-cat-title">${esc(cat.label)}</div>
              <div class="style-cat-apps">${esc(cat.apps)}</div>
            </div>
            <span class="badge badge-teal">${esc(getToneLabel(activeTone))}</span>
          </div>

          <div class="tone-segmented" role="radiogroup" aria-label="${esc(cat.label)} Tone">
            ${STYLE_TONES.map((tone) => `
              <button class="tone-btn ${activeTone === tone.id ? 'active' : ''}"
                data-style-cat="${cat.id}" data-style-tone="${tone.id}">
                ${esc(tone.label)}
              </button>
            `).join('')}
          </div>

          <div class="style-preview-box">
            <span class="section-label" style="display:block; margin-bottom:4px;">Live Output Preview</span>
            ${esc(preview)}
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <div class="hero-header kinetic-stagger" style="--stagger-i:0;">
        <div>
          <span class="section-label">Context Formatting</span>
          <h1>Style</h1>
          <p class="hero-subtitle">Adapts capitalization &amp; punctuation to each app without changing your words.</p>
        </div>
      </div>

      ${categoriesHtml}

      <div style="margin: 18px 0 8px;">
        <span class="section-label">AI Cleanup Rules</span>
      </div>
      <div class="settings-group">
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Remove filler words</div>
            <div class="settings-row-sub">Strips “um”, “uh”, “erm”, “ah” automatically</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.styles.removeFillers ? 'checked' : ''} data-style-flag="removeFillers">
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Fix mid-sentence rephrases</div>
            <div class="settings-row-sub">Resolves “wait no” &amp; “actually make it” edits</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.styles.autoCorrectRephrase ? 'checked' : ''} data-style-flag="autoCorrectRephrase">
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Smart list formatting</div>
            <div class="settings-row-sub">Converts “first… second…” into numbered lists</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.styles.smartFormatting ? 'checked' : ''} data-style-flag="smartFormatting">
            <span class="switch-track"></span>
          </label>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-style-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.styleCat;
        const tone = btn.dataset.styleTone;
        store.update((st) => {
          st.styles[cat] = tone;
        }, 'style-tone');
      });
    });

    container.querySelectorAll('[data-style-flag]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const key = chk.dataset.styleFlag;
        store.update((st) => {
          st.styles[key] = e.target.checked;
        }, 'style-flag');
      });
    });
  }

  /* ------------------------------------------------------------------------
     5. NOTES TAB (Voice Memos & Meeting Capture Studio)
     ------------------------------------------------------------------------ */
  renderNotes(s) {
    const container = document.getElementById('tab-notes');
    const q = this.filters.notesQuery.trim().toLowerCase();
    const list = s.notes.filter((n) => {
      if (this.filters.notesFilter !== 'all' && n.type !== this.filters.notesFilter) return false;
      if (!q) return true;
      return n.title.toLowerCase().includes(q) || n.summary.toLowerCase().includes(q) || n.transcript.toLowerCase().includes(q);
    });

    container.innerHTML = `
      <div class="hero-header kinetic-stagger" style="--stagger-i:0;">
        <div>
          <span class="section-label">Voice Capture &amp; Summaries</span>
          <h1>Notes</h1>
          <p class="hero-subtitle">Voice memos, structured meeting notes &amp; action items.</p>
        </div>
        <button class="btn ${this.isRecordingNote ? 'btn-danger-soft' : 'btn-primary'} btn-sm" id="toggleVoiceNoteBtn">
          ${this.isRecordingNote ? `${icon('stopSquare')}<span>Finish Note</span>` : `${icon('recordCircle')}<span>Record Note</span>`}
        </button>
      </div>

      ${this.isRecordingNote ? `
        <div class="card" style="margin-bottom:14px; border-color:var(--accent-teal);">
          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
            <span class="badge badge-teal">Recording Voice Note…</span>
            <button class="mini-chip" id="cancelVoiceNoteBtn" style="color:var(--accent-coral);">Cancel</button>
          </div>
          <p style="font-size:13.5px; color:var(--ink-secondary); min-height:38px;">
            ${esc(this.noteLiveText || 'Listening… speak naturally to capture a structured voice note.')}
          </p>
        </div>` : ''}

      <div class="kinetic-stagger" style="--stagger-i:1; display:flex; gap:8px; margin-bottom:12px;">
        <button class="mini-chip ${this.filters.notesFilter === 'all' ? 'active' : ''}" data-notes-filter="all">All Notes</button>
        <button class="mini-chip ${this.filters.notesFilter === 'meeting' ? 'active' : ''}" data-notes-filter="meeting">Meetings</button>
        <button class="mini-chip ${this.filters.notesFilter === 'memo' ? 'active' : ''}" data-notes-filter="memo">Voice Memos</button>
      </div>

      <div class="search-bar kinetic-stagger" style="--stagger-i:2;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input type="search" data-search-field="true" id="notesSearchInput" value="${esc(this.filters.notesQuery)}" placeholder="Search summaries &amp; transcripts...">
      </div>

      <div class="list-stack kinetic-stagger" style="--stagger-i:3;">
        ${list.map((note) => `
          <article class="note-card">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
              <span class="badge ${note.type === 'meeting' ? 'badge-lilac' : 'badge-teal'}">
                ${note.type === 'meeting' ? 'Meeting Summary' : 'Voice Memo'}
              </span>
              <span style="font-size:11.5px; color:var(--ink-muted);" class="tabular-nums">
                ${formatDateGroup(note.createdAt)} • ${formatDuration(note.durationSec)}
              </span>
            </div>
            <h3 class="note-card-title">${esc(note.title)}</h3>
            <p class="note-summary">${esc(note.summary)}</p>

            ${note.actionItems?.length ? `
              <div style="padding-top:8px; border-top:1px solid var(--border-hairline);">
                <span class="section-label">Action Items</span>
                <div class="action-items-list">
                  ${note.actionItems.map((ai) => `
                    <label class="action-item-row ${ai.done ? 'is-done' : ''}">
                      <input type="checkbox" ${ai.done ? 'checked' : ''} data-note-id="${note.id}" data-action-id="${ai.id}">
                      <span>${esc(ai.text)}</span>
                    </label>
                  `).join('')}
                </div>
              </div>` : ''}

            <div class="transcript-actions">
              <div class="action-chip-group">
                <button class="mini-chip" data-copy-note="${note.id}">${icon('copy')}<span>Copy Markdown</span></button>
                <button class="mini-chip ${this.tts.isPlaying(note.id) ? 'active' : ''}" data-speak-note="${note.id}">
                  ${this.tts.isPlaying(note.id) ? `${icon('stopSquare')}<span>Stop</span>` : `${icon('volume')}<span>Read</span>`}
                </button>
              </div>
              <button class="mini-chip" data-delete-note="${note.id}" aria-label="Delete note" style="color:var(--accent-coral);">${icon('trash')}</button>
            </div>
          </article>
        `).join('')}
      </div>
    `;

    container.querySelector('#toggleVoiceNoteBtn').addEventListener('click', () => this.toggleNoteRecording());
    container.querySelector('#cancelVoiceNoteBtn')?.addEventListener('click', () => {
      this.noteVoice.cancel();
      this.isRecordingNote = false;
      this.noteLiveText = '';
      this.renderNotes(store.getState());
    });

    container.querySelectorAll('[data-notes-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.filters.notesFilter = btn.dataset.notesFilter;
        this.renderNotes(store.getState());
      });
    });

    const search = container.querySelector('#notesSearchInput');
    search?.addEventListener('input', (e) => {
      this.filters.notesQuery = e.target.value;
      const pos = e.target.selectionStart;
      this.renderNotes(store.getState());
      const next = document.getElementById('notesSearchInput');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });

    container.querySelectorAll('[data-note-id][data-action-id]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const nid = chk.dataset.noteId;
        const aid = chk.dataset.actionId;
        store.update((st) => {
          const note = st.notes.find((n) => n.id === nid);
          const item = note?.actionItems?.find((a) => a.id === aid);
          if (item) item.done = chk.checked;
        });
      });
    });

    container.querySelectorAll('[data-copy-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = store.getState().notes.find((x) => x.id === btn.dataset.copyNote);
        if (!n) return;
        const md = `# ${n.title}\n\n${n.summary}\n\n## Action Items\n${n.actionItems.map((a) => `- [${a.done ? 'x' : ' '}] ${a.text}`).join('\n')}\n\n## Transcript\n${n.transcript}`;
        navigator.clipboard?.writeText(md).catch(() => {});
        this.showToast('Copied Markdown note');
      });
    });

    container.querySelectorAll('[data-speak-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const n = store.getState().notes.find((x) => x.id === btn.dataset.speakNote);
        if (!n) return;
        const st = store.getState();
        this.tts.speak(`${n.title}. ${n.summary}`, {
          id: n.id,
          tts: st.tts,
          lang: st.languages[0]
        });
      });
    });

    container.querySelectorAll('[data-delete-note]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.deleteNote;
        store.update((st) => {
          st.notes = st.notes.filter((x) => x.id !== id);
        });
        this.showToast('Note deleted');
      });
    });
  }

  async toggleNoteRecording() {
    if (this.isRecordingNote) {
      const { rawText, durationSec } = this.noteVoice.stop();
      this.isRecordingNote = false;
      this.noteLiveText = '';
      if (rawText) {
        const s = store.getState();
        const polished = polishTranscript(rawText, {
          styles: s.styles,
          dictionary: s.dictionary,
          snippets: s.snippets,
          category: 'other',
          durationSec
        }).polished;
        const firstSentence = polished.split(/[.!?\n]/)[0]?.slice(0, 48) || 'Quick Voice Note';
        store.update((st) => {
          st.notes.unshift({
            id: `n_${Date.now()}`,
            title: firstSentence,
            type: 'memo',
            createdAt: Date.now(),
            durationSec: Math.round(durationSec),
            summary: polished,
            transcript: polished,
            actionItems: [{ id: `ai_${Date.now()}`, text: 'Review captured voice note', done: false }]
          });
        });
        this.showToast('Saved Voice Note');
      }
      this.renderNotes(store.getState());
      return;
    }

    this.isRecordingNote = true;
    this.noteLiveText = '';
    this.renderNotes(store.getState());

    await this.noteVoice.start({
      lang: store.getState().languages[0] || 'en-US',
      simulatedText: 'note to self uh first finalize vox flow android mobile layout second verify vercel deployment caching headers',
      onInterim: (text) => {
        this.noteLiveText = text;
        const p = document.querySelector('#tab-notes .card p');
        if (p) p.textContent = text;
      }
    });
  }

  /* ------------------------------------------------------------------------
     6. ANDROID APP SANDBOX SIMULATOR (WhatsApp, Slack, Gmail, Search, Keep)
     ------------------------------------------------------------------------ */
  openSandbox(appId) {
    const app = SANDBOX_APPS.find((a) => a.id === appId) || SANDBOX_APPS[0];
    this.openSandboxApp = app;
    if (!this.sandboxMessages[app.id]) {
      this.sandboxMessages[app.id] = [...app.contextMessages];
    }

    this.bubble.setTargetContext({
      appId: app.id,
      appName: app.name,
      appColor: app.color,
      category: app.category,
      demoSpeech: app.demoSpeech
    });

    this.renderSandbox();
    this.sandboxOverlay.classList.add('open');
    this.sandboxOverlay.setAttribute('aria-hidden', 'false');

    setTimeout(() => {
      const box = document.getElementById('sandboxInputBox');
      box?.focus();
    }, 260);
  }

  closeSandbox() {
    this.sandboxOverlay.classList.remove('open');
    this.sandboxOverlay.setAttribute('aria-hidden', 'true');
    this.openSandboxApp = null;
    this.bubble.activeTargetEl = null;
    this.bubble.isSearchFocused = false;
    this.bubble.wakeFromShrink();
    this.bubble.setTargetContext({ appId: 'voxflow', appName: 'VoxFlow', appColor: '#034F46', category: 'other' });
  }

  renderSandbox() {
    const app = this.openSandboxApp;
    if (!app) return;
    const s = store.getState();
    const activeTone = getToneLabel(s.styles[app.category]);
    const msgs = this.sandboxMessages[app.id] || [];

    this.sandboxOverlay.innerHTML = `
      <div class="sandbox-topbar" style="border-bottom-color:${app.color}22;">
        <div style="display:flex; align-items:center; gap:10px;">
          <button class="icon-btn" id="closeSandboxBtn" aria-label="Back to VoxFlow">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <path d="m15 18-6-6 6-6"/>
            </svg>
          </button>
          <div class="sandbox-app-icon" style="background:${app.color}; width:34px; height:34px;">${icon(app.iconKey)}</div>
          <div>
            <div style="font-size:15px; font-weight:700; line-height:1.15;">${esc(app.headerTitle)}</div>
            <div style="font-size:11.5px; color:var(--ink-muted);">${esc(app.headerSub)}</div>
          </div>
        </div>
        <span class="badge badge-teal">${esc(activeTone)}</span>
      </div>

      <div class="sandbox-canvas" id="sandboxCanvas">
        <div class="card-muted" style="font-size:12.5px; color:var(--ink-secondary);">
          <strong>${esc(app.name)} Overlay Active:</strong> Focus the text field below and tap the floating <strong>Flow Bubble</strong> (or <em>Demo Voice</em>) to dictate in <strong>${esc(activeTone)}</strong> style.
          ${app.isSearchField ? '<br><em>Notice:</em> Search-field auto-shrink minimizes the Flow Bubble automatically.' : ''}
        </div>
        ${msgs.map((m) => `
          <div style="align-self:${m.from === 'me' ? 'flex-end' : 'flex-start'}; max-width:82%; padding:10px 14px; border-radius:18px; font-size:14px; line-height:1.45;
            background:${m.from === 'me' ? app.color : 'var(--bg-surface)'};
            color:${m.from === 'me' ? '#fff' : 'var(--ink-primary)'};
            border:${m.from === 'me' ? 'none' : '1px solid var(--border-hairline)'};">
            ${esc(m.text)}
            <div style="font-size:10px; opacity:0.7; margin-top:4px; text-align:right;">${esc(m.time)}</div>
          </div>
        `).join('')}
      </div>

      <div class="sandbox-composer">
        <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px;">
          <span style="font-size:11.5px; color:var(--ink-muted);">Tap bubble to speak live</span>
          <button class="mini-chip active" id="sandboxDemoVoiceBtn">${icon('sparkles')}<span>Demo Voice (${esc(app.name)})</span></button>
        </div>
        <div style="display:flex; align-items:flex-end; gap:8px;">
          <textarea class="sandbox-input-box" id="sandboxInputBox"
            data-search-field="${app.isSearchField ? 'true' : 'false'}"
            placeholder="${esc(app.placeholder)}"></textarea>
          <button class="btn btn-primary btn-sm" id="sandboxSendBtn" style="height:46px; padding:0 16px; background:${app.color};">
            Send
          </button>
        </div>
      </div>
    `;

    this.sandboxOverlay.querySelector('#closeSandboxBtn').addEventListener('click', () => this.closeSandbox());

    const input = this.sandboxOverlay.querySelector('#sandboxInputBox');
    input.addEventListener('focus', () => this.bubble.registerFocusedInput(input));

    this.sandboxOverlay.querySelector('#sandboxDemoVoiceBtn').addEventListener('click', () => {
      this.bubble.registerFocusedInput(input);
      this.bubble.startRecording({ forceSimulated: true, simulatedText: app.demoSpeech });
    });

    this.sandboxOverlay.querySelector('#sandboxSendBtn').addEventListener('click', () => {
      const val = input.value.trim();
      if (!val) return;
      this.sandboxMessages[app.id].push({
        from: 'me',
        text: val,
        time: formatTime(Date.now())
      });
      input.value = '';
      this.renderSandbox();
      const canvas = document.getElementById('sandboxCanvas');
      if (canvas) canvas.scrollTop = canvas.scrollHeight;
    });
  }

  /* ------------------------------------------------------------------------
     7. ONBOARDING 4-STEP STACK (Welcome, Languages, Permissions, Practice)
     ------------------------------------------------------------------------ */
  renderOnboarding(s) {
    this.onboardingOverlay.classList.remove('hidden');
    this.onboardingOverlay.setAttribute('aria-hidden', 'false');
    const step = s.onboardingStep || 0;
    this.renderedOnboardingStep = step;

    let bodyHtml = '';
    let footerHtml = '';

    if (step === 0) {
      bodyHtml = `
        <div style="margin:auto 0; padding:12px 0;">
          <div class="brand-lockup" style="margin-bottom:24px;">
            <div class="brand-mark" style="width:42px; height:42px; border-radius:13px;">
              <span></span><span></span><span></span><span></span>
            </div>
            <span class="brand-name" style="font-size:28px;">VoxFlow</span>
          </div>
          <h1 class="editorial-title" style="font-size:44px; margin-bottom:14px;">Speak naturally.<br>Write effortlessly.</h1>
          <p style="font-size:15.5px; color:var(--ink-secondary); line-height:1.55; margin-bottom:28px;">
            Your voice-to-text overlay across every Android app. Speak messy thoughts — VoxFlow strips fillers, fixes rephrases, and matches every app’s style.
          </p>
          <div style="display:flex; flex-direction:column; gap:10px;">
            <button class="btn btn-primary btn-block" data-auth-provider="Google">Continue with Google</button>
            <button class="btn btn-secondary btn-block" data-auth-provider="Microsoft">Continue with Microsoft</button>
            <button class="btn btn-soft btn-block" data-auth-provider="Email">Continue with Email</button>
            <button class="btn btn-secondary btn-block" id="onbOpenFaceGuideBtn" style="border-color:var(--accent-teal-border); color:var(--accent-teal);">
              ${FACE_GUIDE_ICON}<span>Interactive Face Guide</span>
            </button>
          </div>
        </div>
      `;
      footerHtml = `
        <button class="btn btn-soft btn-block" id="onbSkipBtn">Skip onboarding &amp; explore</button>
      `;
    } else if (step === 1) {
      const selected = new Set(s.languages);
      bodyHtml = `
        <span class="section-label">Step 2 of 4</span>
        <h2 class="editorial-title" style="font-size:32px; margin:6px 0 8px;">Choose dictation languages</h2>
        <p style="font-size:13.5px; color:var(--ink-secondary); margin-bottom:14px;">Select 1 or more of 100+ supported languages and regional dialects.</p>
        <div class="search-bar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
          </svg>
          <input type="search" id="onbLangSearch" data-dictation-ignore="true" placeholder="Search English, Hinglish, Hindi, Spanish...">
        </div>
        <div class="settings-group" id="onbLangList" style="overflow-y:auto; flex:1;">
          ${this.buildLanguageRowsHtml(LANGUAGES_CATALOG.slice(0, 45), selected)}
        </div>
      `;
      footerHtml = `
        <button class="btn btn-primary btn-block" id="onbNextBtn">Continue (${s.languages.length} selected)</button>
      `;
    } else if (step === 2) {
      const p = s.permissions;
      bodyHtml = `
        <span class="section-label">Step 3 of 4</span>
        <h2 class="editorial-title" style="font-size:32px; margin:6px 0 8px;">Android permissions</h2>
        <p style="font-size:13.5px; color:var(--ink-secondary); margin-bottom:16px;">VoxFlow integrates alongside Gboard or Samsung Keyboard using Android’s lightweight overlay bridge.</p>
        <div class="settings-group">
          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-title">Microphone Access</div>
              <div class="settings-row-sub">${p.microphone ? 'Granted — live audio waveform ready' : 'Required to capture your voice'}</div>
            </div>
            <button class="btn ${p.microphone ? 'btn-soft' : 'btn-primary'} btn-sm" id="onbReqMicBtn">
              ${p.microphone ? `${icon('check')}<span>Granted</span>` : 'Allow'}
            </button>
          </div>
          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-title">Display Over Other Apps</div>
              <div class="settings-row-sub">Keeps the Flow Bubble floating beside text fields</div>
            </div>
            <label class="switch">
              <input type="checkbox" ${p.overlay ? 'checked' : ''} data-perm-key="overlay">
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-title">Accessibility Service</div>
              <div class="settings-row-sub">Detects active inputs &amp; inserts polished text</div>
            </div>
            <label class="switch">
              <input type="checkbox" ${p.accessibility ? 'checked' : ''} data-perm-key="accessibility">
              <span class="switch-track"></span>
            </label>
          </div>
          <div class="settings-row">
            <div class="settings-row-info">
              <div class="settings-row-title">Unrestricted Battery</div>
              <div class="settings-row-sub">Prevents Android from pausing background dictation</div>
            </div>
            <label class="switch">
              <input type="checkbox" ${p.batteryUnrestricted ? 'checked' : ''} data-perm-key="batteryUnrestricted">
              <span class="switch-track"></span>
            </label>
          </div>
        </div>
      `;
      footerHtml = `
        <button class="btn btn-primary btn-block" id="onbNextBtn">Continue to Practice</button>
      `;
    } else {
      const prompt = PRACTICE_PROMPTS[this.practicePromptIdx % PRACTICE_PROMPTS.length];
      bodyHtml = `
        <span class="section-label">Step 4 of 4</span>
        <h2 class="editorial-title" style="font-size:32px; margin:6px 0 8px;">Give it a try!</h2>
        <p style="font-size:13.5px; color:var(--ink-secondary); margin-bottom:14px;">Focus the practice box below and tap the floating <strong>Flow Bubble</strong>, or tap <em>Try Demo Voice</em>:</p>
        <div class="card-muted" style="margin-bottom:12px; font-size:13.5px; font-style:italic; font-family:var(--font-serif);">
          ${esc(prompt)}
        </div>
        <textarea class="field-textarea" id="onbPracticeInput" placeholder="Tap here, then dictate with the Flow Bubble…" style="min-height:125px;"></textarea>
        <div style="display:flex; gap:8px; margin-top:10px;">
          <button class="mini-chip active" id="onbTryDemoBtn">${icon('sparkles')}<span>Try Demo Voice</span></button>
          <button class="mini-chip" id="onbNextPromptBtn">Next sample prompt</button>
        </div>
      `;
      footerHtml = `
        <button class="btn btn-primary btn-block" id="onbFinishBtn">Enter VoxFlow</button>
      `;
    }

    this.onboardingOverlay.innerHTML = `
      <div class="onboarding-progress">
        ${[0, 1, 2, 3].map((i) => `<span class="onboarding-pip ${i <= step ? 'active' : ''}"></span>`).join('')}
      </div>
      <div class="onboarding-body">${bodyHtml}</div>
      <div class="onboarding-footer">${footerHtml}</div>
    `;

    this.bindOnboardingEvents(step);
  }

  toggleLanguageSelection(code, checked, chk, reason = 'update') {
    store.update((st) => {
      if (checked && !st.languages.includes(code)) {
        st.languages.unshift(code);
      } else if (!checked) {
        if (st.languages.length <= 1) {
          chk.checked = true;
          this.showToast('Keep at least 1 dictation language active');
          return;
        }
        st.languages = st.languages.filter((c) => c !== code);
      }
    }, reason);
  }

  buildLanguageRowsHtml(langs, selectedSet) {
    return langs.map((l) => `
      <label class="settings-row" style="cursor:pointer;">
        <div class="settings-row-info">
          <div class="settings-row-title">${esc(l.name)}</div>
          <div class="settings-row-sub">${esc(l.native)} • ${esc(l.code)}</div>
        </div>
        <input type="checkbox" data-lang-code="${l.code}" ${selectedSet.has(l.code) ? 'checked' : ''} style="width:18px; height:18px; accent-color:var(--accent-teal);">
      </label>
    `).join('');
  }

  bindOnboardingEvents(step) {
    this.onboardingOverlay.querySelectorAll('[data-auth-provider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        store.update((s) => {
          s.user.authProvider = btn.dataset.authProvider;
          s.onboardingStep = 1;
        });
      });
    });

    this.onboardingOverlay.querySelector('#onbOpenFaceGuideBtn')?.addEventListener('click', () => {
      this.ensureTutorial().open(0);
    });

    this.onboardingOverlay.querySelector('#onbSkipBtn')?.addEventListener('click', () => {
      store.update((s) => {
        s.onboardingDone = true;
      });
      this.ensureTutorial().maybeAutoOpenOnFirstVisit();
    });

    this.onboardingOverlay.querySelector('#onbNextBtn')?.addEventListener('click', () => {
      store.update((s) => {
        s.onboardingStep = Math.min(3, (s.onboardingStep || 0) + 1);
      });
    });

    this.onboardingOverlay.querySelector('#onbFinishBtn')?.addEventListener('click', () => {
      store.update((s) => {
        s.onboardingDone = true;
      });
      this.showToast('Welcome to VoxFlow — Flow Bubble is live');
      this.ensureTutorial().maybeAutoOpenOnFirstVisit();
    });

    if (step === 1) {
      const listEl = this.onboardingOverlay.querySelector('#onbLangList');
      const bindLangChecks = () => {
        listEl.querySelectorAll('[data-lang-code]').forEach((chk) => {
          chk.addEventListener('change', () => {
            this.toggleLanguageSelection(chk.dataset.langCode, chk.checked, chk, 'onboarding-lang');
          });
        });
      };
      bindLangChecks();

      this.onboardingOverlay.querySelector('#onbLangSearch')?.addEventListener('input', (e) => {
        const q = e.target.value.trim().toLowerCase();
        const matches = LANGUAGES_CATALOG.filter((l) =>
          !q || l.name.toLowerCase().includes(q) || l.native.toLowerCase().includes(q) || l.code.toLowerCase().includes(q)
        ).slice(0, 60);
        listEl.innerHTML = this.buildLanguageRowsHtml(matches, new Set(store.getState().languages));
        bindLangChecks();
      });
    }

    if (step === 2) {
      this.onboardingOverlay.querySelector('#onbReqMicBtn')?.addEventListener('click', async () => {
        const ok = await VoiceEngine.checkMicPermission();
        store.update((s) => {
          s.permissions.microphone = ok;
        });
        this.showToast(ok ? 'Microphone access granted' : 'Mic blocked in browser — Demo Voice still works');
      });

      this.onboardingOverlay.querySelectorAll('[data-perm-key]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const k = chk.dataset.permKey;
          if (nativeBridge.isNative()) {
            if (k === 'overlay' && chk.checked) {
              await nativeBridge.requestOverlayPermission();
              const check = await nativeBridge.checkOverlayPermission();
              store.update((s) => { s.permissions.overlay = Boolean(check.granted); });
              this.showToast(check.granted ? 'Display Over Other Apps granted' : 'Enable VoxFlow in Android Overlay settings');
              return;
            }
            if (k === 'accessibility' && chk.checked) {
              await nativeBridge.requestAccessibilitySettings();
              const check = await nativeBridge.checkAccessibilityPermission();
              store.update((s) => { s.permissions.accessibility = Boolean(check.granted); });
              this.showToast(check.granted ? 'Accessibility Service enabled' : 'Enable VoxFlow in Android Accessibility settings');
              return;
            }
            if (k === 'batteryUnrestricted' && chk.checked) {
              await nativeBridge.requestBatteryOptimization();
              const check = await nativeBridge.checkBatteryOptimization();
              store.update((s) => { s.permissions.batteryUnrestricted = Boolean(check.granted); });
              return;
            }
          }
          store.update((s) => {
            s.permissions[k] = chk.checked;
          });
        });
      });
    }

    if (step === 3) {
      const box = this.onboardingOverlay.querySelector('#onbPracticeInput');
      box?.addEventListener('focus', () => {
        this.bubble.setTargetContext({ appId: 'practice', appName: 'Practice', appColor: '#034F46', category: 'other' });
        this.bubble.registerFocusedInput(box);
      });
      this.onboardingOverlay.querySelector('#onbTryDemoBtn')?.addEventListener('click', () => {
        this.bubble.setTargetContext({ appId: 'practice', appName: 'Practice', appColor: '#034F46', category: 'other' });
        this.bubble.registerFocusedInput(box);
        this.bubble.startRecording({
          forceSimulated: true,
          simulatedText: 'hey uh team let us move the review to wednesday wait no thursday at 2 pm and deploy vox flow on vercel'
        });
      });
      this.onboardingOverlay.querySelector('#onbNextPromptBtn')?.addEventListener('click', () => {
        this.practicePromptIdx += 1;
        this.renderOnboarding(store.getState());
      });
    }
  }

  /* ------------------------------------------------------------------------
     8. BOTTOM SHEETS (Settings, Add Word, Add Snippet, Languages, Repair)
     ------------------------------------------------------------------------ */
  openSheet(title, html, onBind) {
    this.sheetTitle.textContent = title;
    this.sheetBody.innerHTML = html;
    this.sheetBackdrop.classList.add('open');
    this.sheetBackdrop.setAttribute('aria-hidden', 'false');
    onBind?.(this.sheetBody);
  }

  closeSheet() {
    this.sheetBackdrop.classList.remove('open');
    this.sheetBackdrop.setAttribute('aria-hidden', 'true');
  }

  openDictionaryDrawer() {
    const renderRows = (body, q = '') => {
      const s = store.getState();
      const items = s.dictionary.filter((d) =>
        !q || d.term.toLowerCase().includes(q) || (d.phonetic || '').toLowerCase().includes(q)
      );
      body.querySelector('#drawerDictList').innerHTML = items.length ? items.map((entry) => `
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">${esc(entry.term)}</div>
            <div class="settings-row-sub">${entry.phonetic ? `Sounds like “${esc(entry.phonetic)}” • ` : ''}${entry.source}</div>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="mini-chip" data-drawer-edit="${entry.id}" aria-label="Edit">${icon('edit')}</button>
            <button class="mini-chip" data-drawer-del="${entry.id}" aria-label="Delete" style="color:var(--accent-coral);">${icon('close')}</button>
          </div>
        </div>
      `).join('') : `<div style="padding:18px; text-align:center; color:var(--ink-muted); font-size:13px;">No matching vocabulary.</div>`;

      body.querySelectorAll('[data-drawer-edit]').forEach((b) => {
        b.addEventListener('click', () => {
          const item = store.getState().dictionary.find((d) => d.id === b.dataset.drawerEdit);
          if (item) this.openAddWordSheet(item);
        });
      });
      body.querySelectorAll('[data-drawer-del]').forEach((b) => {
        b.addEventListener('click', () => {
          const id = b.dataset.drawerDel;
          store.update((st) => { st.dictionary = st.dictionary.filter((d) => d.id !== id); });
          renderRows(body, body.querySelector('#drawerDictSearch').value.trim().toLowerCase());
          this.showToast('Removed from Dictionary', { iconName: 'trash' });
        });
      });
    };

    this.openSheet('Custom Dictionary Drawer', `
      <div class="search-bar" style="margin-bottom:0;">
        ${icon('search')}
        <input type="search" data-dictation-ignore="true" id="drawerDictSearch" placeholder="Search custom words...">
      </div>
      <div style="display:flex; gap:8px;">
        <input type="text" class="field-input" data-dictation-ignore="true" id="drawerQuickWord" placeholder="Quick add word (e.g. Naimish, Shizuku)" style="padding:9px 12px;">
        <button class="btn btn-primary btn-sm" id="drawerQuickAddBtn">${icon('plus')}<span>Add</span></button>
      </div>
      <div class="settings-group" id="drawerDictList"></div>
    `, (body) => {
      renderRows(body, '');
      body.querySelector('#drawerDictSearch').addEventListener('input', (e) => {
        renderRows(body, e.target.value.trim().toLowerCase());
      });
      body.querySelector('#drawerQuickAddBtn').addEventListener('click', () => {
        const term = body.querySelector('#drawerQuickWord').value.trim();
        if (!term) return;
        store.update((st) => {
          st.dictionary.unshift({ id: `d_${Date.now()}`, term, phonetic: '', source: 'manual', uses: 0 });
        });
        body.querySelector('#drawerQuickWord').value = '';
        renderRows(body, body.querySelector('#drawerDictSearch').value.trim().toLowerCase());
        this.showToast(`Added “${term}”`, { iconName: 'check' });
      });
    });
  }

  openAddWordSheet(existing = null) {
    this.openSheet(existing ? 'Edit Dictionary Word' : 'Add to Dictionary', `
      <div class="field-group">
        <label class="field-label">Word or Proper Noun</label>
        <input type="text" class="field-input" id="newWordTerm" value="${esc(existing?.term || '')}" placeholder="e.g. Shizuku, Next.js, Naimish">
      </div>
      <div class="field-group">
        <label class="field-label">Phonetic / Spoken Match (Optional)</label>
        <input type="text" class="field-input" id="newWordPhonetic" value="${esc(existing?.phonetic || '')}" placeholder="e.g. shi zu ku, nay mish">
      </div>
      <button class="btn btn-primary btn-block" id="saveNewWordBtn">${existing ? 'Update Word' : 'Save Word'}</button>
    `, (body) => {
      body.querySelector('#saveNewWordBtn').addEventListener('click', () => {
        const term = body.querySelector('#newWordTerm').value.trim();
        const phonetic = body.querySelector('#newWordPhonetic').value.trim();
        if (!term) return;
        store.update((s) => {
          if (existing) {
            const target = s.dictionary.find((d) => d.id === existing.id);
            if (target) {
              target.term = term;
              target.phonetic = phonetic;
            }
          } else {
            s.dictionary.unshift({
              id: `d_${Date.now()}`,
              term,
              phonetic,
              source: 'manual',
              uses: 0
            });
          }
        });
        this.closeSheet();
        this.showToast(existing ? `Updated “${term}”` : `Added “${term}” to Dictionary`, { iconName: 'check' });
      });
    });
  }

  openAddSnippetSheet(prefillExpansion = '', existing = null) {
    const initialTrig = existing ? existing.trigger : '';
    this.openSheet(existing ? 'Edit Voice Snippet' : 'New Voice Snippet', `
      <div class="field-group">
        <label class="field-label">
          <span>Spoken Trigger Phrase</span>
          <span id="triggerCharCount" class="tabular-nums">${initialTrig.length} / ${MAX_SNIPPET_TRIGGER_LEN}</span>
        </label>
        <input type="text" class="field-input" id="newSnippetTrigger" maxlength="${MAX_SNIPPET_TRIGGER_LEN}" value="${esc(initialTrig)}" placeholder="e.g. my email, my github">
      </div>
      <div class="field-group">
        <label class="field-label">Expanded Output Text</label>
        <textarea class="field-textarea" id="newSnippetExpansion" placeholder="Text inserted automatically when you say the trigger...">${esc(existing ? existing.expansion : prefillExpansion)}</textarea>
      </div>
      <button class="btn btn-primary btn-block" id="saveNewSnippetBtn">${existing ? 'Update Snippet' : 'Save Snippet'}</button>
    `, (body) => {
      const trigInput = body.querySelector('#newSnippetTrigger');
      const countEl = body.querySelector('#triggerCharCount');
      trigInput.addEventListener('input', () => {
        countEl.textContent = `${trigInput.value.length} / ${MAX_SNIPPET_TRIGGER_LEN}`;
      });
      body.querySelector('#saveNewSnippetBtn').addEventListener('click', () => {
        const trigger = trigInput.value.trim().slice(0, MAX_SNIPPET_TRIGGER_LEN);
        const expansion = body.querySelector('#newSnippetExpansion').value.trim();
        if (!trigger || !expansion) return;
        store.update((s) => {
          if (existing) {
            const target = s.snippets.find((x) => x.id === existing.id);
            if (target) {
              target.trigger = trigger;
              target.expansion = expansion;
            }
          } else {
            s.snippets.unshift({
              id: `s_${Date.now()}`,
              trigger,
              expansion,
              uses: 0
            });
          }
        });
        this.closeSheet();
        this.showToast(existing ? `Updated snippet “${trigger}”` : `Snippet “${trigger}” saved`, { iconName: 'check' });
      });
    });
  }

  openLanguagePickerSheet() {
    const renderList = (body, q = '') => {
      const s = store.getState();
      const selected = new Set(s.languages);
      const filtered = LANGUAGES_CATALOG.filter((l) =>
        !q || l.name.toLowerCase().includes(q) || l.native.toLowerCase().includes(q) || l.code.toLowerCase().includes(q)
      );
      body.querySelector('#langPickerList').innerHTML = this.buildLanguageRowsHtml(filtered, selected);
      body.querySelectorAll('[data-lang-code]').forEach((chk) => {
        chk.addEventListener('change', () => {
          this.toggleLanguageSelection(chk.dataset.langCode, chk.checked, chk);
        });
      });
    };

    this.openSheet(`Dictation Languages (${LANGUAGES_CATALOG.length})`, `
      <div class="search-bar" style="margin-bottom:0;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
        </svg>
        <input type="search" data-dictation-ignore="true" id="langSheetSearch" placeholder="Search 100+ languages &amp; dialects...">
      </div>
      <div class="settings-group" id="langPickerList"></div>
    `, (body) => {
      renderList(body, '');
      body.querySelector('#langSheetSearch').addEventListener('input', (e) => {
        renderList(body, e.target.value.trim().toLowerCase());
      });
    });
  }

  async openRepairSheet() {
    if (nativeBridge.isNative()) {
      const [overlayPerm, accPerm, micPerm, batPerm] = await Promise.all([
        nativeBridge.checkOverlayPermission(),
        nativeBridge.checkAccessibilityPermission(),
        nativeBridge.checkMicrophonePermission(),
        nativeBridge.checkBatteryOptimization()
      ]);
      store.update((s) => {
        if (overlayPerm.native) s.permissions.overlay = Boolean(overlayPerm.granted);
        if (accPerm.native) s.permissions.accessibility = Boolean(accPerm.granted);
        if (micPerm.native) s.permissions.microphone = Boolean(micPerm.granted);
        if (batPerm.native) s.permissions.batteryUnrestricted = Boolean(batPerm.granted);
        s.bubble.needsRepair = !(s.permissions.overlay && s.permissions.accessibility);
      }, 'native-permissions');
    }

    const p = store.getState().permissions;
    const isNative = nativeBridge.isNative();
    const rowBadge = (ok, yesLabel = 'Ready', noLabel = 'Enable') => ok
      ? `<span class="badge badge-teal">${yesLabel}</span>`
      : `<span class="badge badge-coral">${noLabel}</span>`;

    this.openSheet('Repair Flow Bubble', `
      <div class="card-muted" style="border-left:3px solid var(--accent-amber);">
        <div style="font-weight:700; margin-bottom:4px;">${isNative ? 'Android System Bridge Diagnostics' : 'Accessibility Overlay Check'}</div>
        <p style="font-size:13px; color:var(--ink-secondary); line-height:1.5;">
          On Android, VoxFlow needs <strong>Display Over Other Apps</strong> for the system-wide floating pill, <strong>Accessibility Service</strong> to auto-type into other apps, and <strong>Microphone</strong> to hear your voice.
        </p>
      </div>
      <div class="settings-group">
        <button class="settings-row" style="width:100%; text-align:left;" id="repairOverlayBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Display Over Other Apps</div>
            <div class="settings-row-sub">${p.overlay ? 'System floating overlay permission active' : 'Tap to grant overlay permission in Android Settings'}</div>
          </div>
          ${rowBadge(p.overlay, 'Verified', 'Grant')}
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="repairAccessibilityBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">VoxFlow Accessibility Service</div>
            <div class="settings-row-sub">${p.accessibility ? 'Bound for cross-app auto-typing' : 'Tap to enable VoxFlow in Accessibility Settings'}</div>
          </div>
          ${rowBadge(p.accessibility, 'Ready', 'Enable')}
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="repairMicBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Microphone Permission</div>
            <div class="settings-row-sub">${p.microphone ? 'Audio capture ready' : 'Tap to allow microphone dictation'}</div>
          </div>
          ${rowBadge(p.microphone, 'Granted', 'Allow')}
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="repairBatteryBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Unrestricted Battery</div>
            <div class="settings-row-sub">${p.batteryUnrestricted ? 'Background service protected' : 'Tap to disable battery restrictions'}</div>
          </div>
          ${rowBadge(p.batteryUnrestricted, 'Optimal', 'Optimize')}
        </button>
      </div>
      <button class="btn btn-primary btn-block" id="runReconnectBtn">${isNative ? 'Verify &amp; Start Floating Overlay' : 'Reconnect Flow Bubble'}</button>
    `, (body) => {
      body.querySelector('#repairOverlayBtn')?.addEventListener('click', async () => {
        if (isNative) {
          await nativeBridge.requestOverlayPermission();
        } else {
          store.update((s) => { s.permissions.overlay = true; });
          this.openRepairSheet();
        }
      });
      body.querySelector('#repairAccessibilityBtn')?.addEventListener('click', async () => {
        if (isNative) {
          await nativeBridge.requestAccessibilitySettings();
        } else {
          store.update((s) => { s.permissions.accessibility = true; });
          this.openRepairSheet();
        }
      });
      body.querySelector('#repairMicBtn')?.addEventListener('click', async () => {
        const ok = await VoiceEngine.checkMicPermission();
        store.update((s) => { s.permissions.microphone = ok; });
        this.openRepairSheet();
      });
      body.querySelector('#repairBatteryBtn')?.addEventListener('click', async () => {
        if (isNative) {
          await nativeBridge.requestBatteryOptimization();
        } else {
          store.update((s) => { s.permissions.batteryUnrestricted = true; });
          this.openRepairSheet();
        }
      });

      body.querySelector('#runReconnectBtn').addEventListener('click', async () => {
        if (isNative) {
          const [overlayPerm, accPerm, micPerm] = await Promise.all([
            nativeBridge.checkOverlayPermission(),
            nativeBridge.checkAccessibilityPermission(),
            nativeBridge.checkMicrophonePermission()
          ]);
          const allGood = Boolean(overlayPerm.granted && accPerm.granted);
          store.update((s) => {
            s.permissions.overlay = Boolean(overlayPerm.granted);
            s.permissions.accessibility = Boolean(accPerm.granted);
            s.permissions.microphone = Boolean(micPerm.granted);
            s.bubble.needsRepair = !allGood;
          });
          if (!overlayPerm.granted) {
            this.showToast('Please enable Display Over Other Apps first', { iconName: 'alertTriangle' });
            await nativeBridge.requestOverlayPermission();
            return;
          }
          if (!accPerm.granted) {
            this.showToast('Please enable VoxFlow Accessibility Service for auto-type', { iconName: 'alertTriangle' });
            await nativeBridge.requestAccessibilitySettings();
            return;
          }
          const res = await nativeBridge.toggleFloatingOverlay(true, {
            size: store.getState().bubble?.size ?? 0.85,
            whisperMode: Boolean(store.getState().bubble?.whisperMode),
            lang: store.getState().languages?.[0] || 'en-US',
            theme: document.documentElement?.dataset?.theme || store.getState().theme || 'light'
          });
          this.bubble.nativeOverlayActive = Boolean(res?.active);
          this.bubble.syncFloatButtonsUI?.();
          this.closeSheet();
          this.showToast('Android Floating Overlay & Auto-Type active');
          return;
        }

        store.update((s) => {
          s.bubble.needsRepair = false;
          s.permissions.accessibility = true;
          s.permissions.overlay = true;
        });
        this.closeSheet();
        this.showToast('Flow Bubble reconnected');
      });
    });
  }

  openSettingsSheet() {
    const s = store.getState();
    const b = s.bubble;
    const stopIdx = Math.max(0, BUBBLE_SIZE_STOPS.indexOf(b.size));

    this.openSheet('Settings', `
      <!-- Account & Plan -->
      <div class="card" style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
        <div>
          <div style="font-weight:700; font-size:15px;">${esc(s.user.name)} • ${esc(s.user.authProvider)}</div>
          <div style="font-size:12px; color:var(--ink-muted);">${esc(s.user.email)}</div>
          <div style="margin-top:6px;">
            <span class="badge ${s.user.plan === 'pro' ? 'badge-lilac' : 'badge-muted'}">
              ${s.user.plan === 'pro' ? 'Flow Pro • Unlimited' : `Free Tier • ${s.user.weeklyWordsUsed}/${s.user.weeklyWordLimit}w`}
            </span>
          </div>
        </div>
        <button class="btn btn-soft btn-sm" id="togglePlanDemoBtn">
          ${s.user.plan === 'pro' ? 'Preview Free' : 'Switch to Pro'}
        </button>
      </div>

      <!-- General / Flow Bubble -->
      <span class="section-label">General &amp; Flow Bubble</span>
      <div class="settings-group">
        <div class="settings-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div class="settings-row-title">Flow Bubble Size</div>
            <span class="badge badge-teal tabular-nums" id="bubbleSizeReadout">${b.size}×</span>
          </div>
          <div class="discrete-slider-wrap">
            <input type="range" min="0" max="3" step="1" value="${stopIdx}" class="discrete-slider" id="bubbleSizeSlider">
            <div class="discrete-stops tabular-nums" id="bubbleSizeStops">
              ${BUBBLE_SIZE_STOPS.map((v, i) => `<span class="${i === stopIdx ? 'active' : ''}">${v}×${v === 0.85 ? ' (Default)' : ''}</span>`).join('')}
            </div>
          </div>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Shrink the bubble when not in use</div>
            <div class="settings-row-sub">Scales down idle bubble after 5 seconds</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${b.shrinkIdle ? 'checked' : ''} id="chkShrinkIdle">
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Shrink to a dot</div>
            <div class="settings-row-sub">Morphs compact bubble into a minimal dot when idle</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${b.shrinkDot ? 'checked' : ''} ${!b.shrinkIdle ? 'disabled' : ''} id="chkShrinkDot">
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Shrink the bubble in search fields</div>
            <div class="settings-row-sub">Minimizes automatically inside search/filter inputs</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${b.shrinkSearch ? 'checked' : ''} ${!b.shrinkIdle ? 'disabled' : ''} id="chkShrinkSearch">
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="settings-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div class="settings-row-title">Interaction Mode</div>
          <div class="tone-segmented" style="grid-template-columns: repeat(3, 1fr);">
            <button class="tone-btn ${b.interactionMode === 'tap' ? 'active' : ''}" data-imode="tap">Tap</button>
            <button class="tone-btn ${b.interactionMode === 'hold' ? 'active' : ''}" data-imode="hold">Hold</button>
            <button class="tone-btn ${b.interactionMode === 'both' ? 'active' : ''}" data-imode="both">Both</button>
          </div>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Whisper Mode</div>
            <div class="settings-row-sub">Boosts quiet speech sensitivity in silent rooms</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${b.whisperMode ? 'checked' : ''} id="chkWhisperMode">
            <span class="switch-track"></span>
          </label>
        </div>

        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Haptic Feedback</div>
            <div class="settings-row-sub">Subtle vibration on start, stop &amp; undo</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${b.haptics ? 'checked' : ''} id="chkHaptics">
            <span class="switch-track"></span>
          </label>
        </div>
      </div>

      <!-- Languages & Permissions -->
      <span class="section-label">Languages &amp; Android System</span>
      <div class="settings-group">
        <button class="settings-row" style="width:100%; text-align:left;" id="openLangSheetBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Dictation Languages</div>
            <div class="settings-row-sub">${esc(s.languages.join(', '))} (100+ supported)</div>
          </div>
          <span style="color:var(--ink-muted); display:inline-flex;">${icon('chevronRight')}</span>
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="openAndroidPermsBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Android Overlay &amp; Auto-Type</div>
            <div class="settings-row-sub">${s.permissions.overlay && s.permissions.accessibility ? 'Floating overlay &amp; Accessibility ready' : 'Grant overlay &amp; accessibility permissions'}</div>
          </div>
          <span class="badge ${s.permissions.overlay && s.permissions.accessibility ? 'badge-teal' : 'badge-amber'}">
            ${s.permissions.overlay && s.permissions.accessibility ? 'Ready' : 'Setup'}
          </span>
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="simulateRepairBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Test Bubble Repair Diagnostics</div>
            <div class="settings-row-sub">Simulate accessibility drop &amp; reconnect flow</div>
          </div>
          <span class="badge badge-muted">Test</span>
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="openFaceGuideFromSettingsBtn">
          <div class="settings-row-info">
            <div class="settings-row-title" style="display:flex; align-items:center; gap:7px;">
              <span style="color:var(--accent-teal); display:inline-flex;">${FACE_GUIDE_ICON}</span>
              <span>Interactive Face Guide</span>
            </div>
            <div class="settings-row-sub">Animated SVG voice guide &amp; live dictation demo</div>
          </div>
          <span style="color:var(--ink-muted); display:inline-flex;">${icon('chevronRight')}</span>
        </button>
        <button class="settings-row" style="width:100%; text-align:left;" id="replayOnboardingBtn">
          <div class="settings-row-info">
            <div class="settings-row-title">Replay Onboarding Walkthrough</div>
            <div class="settings-row-sub">Welcome, languages, permissions &amp; practice</div>
          </div>
          <span style="color:var(--ink-muted); display:inline-flex;">${icon('chevronRight')}</span>
        </button>
      </div>

      <!-- AI Polish Engine (Offline + Optional Gemini Key) -->
      <span class="section-label">AI Polish Engine (LocalStorage)</span>
      <div class="settings-group">
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Use Optional Gemini API Polish</div>
            <div class="settings-row-sub">Enhances offline cleanup when key is provided &amp; online</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.ai?.useGemini ? 'checked' : ''} id="chkUseGemini">
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="settings-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div style="display:flex; align-items:center; justify-content:space-between;">
            <div class="settings-row-title">Gemini API Key (Optional)</div>
            <span class="badge ${s.ai?.geminiApiKey ? 'badge-teal' : 'badge-muted'}">
              ${s.ai?.geminiApiKey ? 'Stored Locally' : 'Offline Mode'}
            </span>
          </div>
          <div style="display:flex; gap:8px;">
            <input type="password" class="field-input" data-dictation-ignore="true" id="geminiApiKeyInput"
              value="${esc(s.ai?.geminiApiKey || '')}" placeholder="AIza... (saved only in localStorage)" style="padding:9px 12px; font-size:13px;">
            <button class="btn btn-primary btn-sm" id="saveGeminiKeyBtn">Save</button>
          </div>
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <span style="font-size:11.5px; color:var(--ink-muted);">Model</span>
            <select id="geminiModelSelect" class="field-input" style="width:auto; padding:6px 10px; font-size:12px;">
              <option value="gemini-2.5-flash" ${(s.ai?.geminiModel || 'gemini-2.5-flash') === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash</option>
              <option value="gemini-2.0-flash" ${s.ai?.geminiModel === 'gemini-2.0-flash' ? 'selected' : ''}>gemini-2.0-flash</option>
            </select>
          </div>
        </div>
      </div>

      <!-- Read Aloud TTS (ElevenLabs Optional + SpeechSynthesis Fallback) -->
      <span class="section-label">Read Aloud TTS (LocalStorage)</span>
      <div class="settings-group">
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Auto-Copy Polished Text</div>
            <div class="settings-row-sub">Copies every completed dictation directly to clipboard</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.bubble.autoCopy !== false ? 'checked' : ''} id="chkAutoCopy">
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Use Optional ElevenLabs TTS</div>
            <div class="settings-row-sub">Falls back to browser SpeechSynthesis when offline/unset</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.tts?.useElevenLabs ? 'checked' : ''} id="chkUseElevenLabs">
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="settings-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div style="display:flex; align-items:center; justify-content:space-between;">
            <div class="settings-row-title">ElevenLabs API Key &amp; Voice ID</div>
            <span class="badge ${s.tts?.elevenLabsApiKey ? 'badge-teal' : 'badge-muted'}">
              ${s.tts?.elevenLabsApiKey ? 'Stored Locally' : 'Browser TTS'}
            </span>
          </div>
          <input type="password" class="field-input" data-dictation-ignore="true" id="elevenLabsKeyInput"
            value="${esc(s.tts?.elevenLabsApiKey || '')}" placeholder="ElevenLabs xi-api-key (localStorage)" style="padding:9px 12px; font-size:13px;">
          <div style="display:flex; gap:8px;">
            <input type="text" class="field-input" data-dictation-ignore="true" id="elevenLabsVoiceIdInput"
              value="${esc(s.tts?.voiceId || '21m00Tcm4TlvDq8ikWAM')}" placeholder="Voice ID (e.g. 21m00Tcm4TlvDq8ikWAM)" style="padding:9px 12px; font-size:12.5px; font-family:var(--font-mono);">
            <button class="btn btn-primary btn-sm" id="saveElevenLabsBtn">Save</button>
          </div>
        </div>
      </div>

      <!-- Appearance & Privacy -->
      <span class="section-label">Appearance &amp; Privacy</span>
      <div class="settings-group">
        <div class="settings-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div class="settings-row-title">Theme</div>
          <div class="tone-segmented" style="grid-template-columns: repeat(3, 1fr);">
            <button class="tone-btn ${s.theme === 'light' ? 'active' : ''}" data-theme-opt="light">Warm-Cream</button>
            <button class="tone-btn ${s.theme === 'dark' ? 'active' : ''}" data-theme-opt="dark">Obsidian</button>
            <button class="tone-btn ${s.theme === 'system' ? 'active' : ''}" data-theme-opt="system">System</button>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Zero Data Retention</div>
            <div class="settings-row-sub">Skip saving future transcripts to local history</div>
          </div>
          <label class="switch">
            <input type="checkbox" ${s.privacy.zeroDataRetention ? 'checked' : ''} id="chkZeroRetention">
            <span class="switch-track"></span>
          </label>
        </div>
      </div>

      <button class="btn btn-danger-soft btn-block" id="resetDemoDataBtn">Reset Demo Data</button>
    `, (body) => {
      body.querySelector('#togglePlanDemoBtn').addEventListener('click', () => {
        store.update((st) => {
          st.user.plan = st.user.plan === 'pro' ? 'free' : 'pro';
        });
        this.openSettingsSheet();
      });

      const slider = body.querySelector('#bubbleSizeSlider');
      slider.addEventListener('input', (e) => {
        const idx = Number(e.target.value);
        const val = BUBBLE_SIZE_STOPS[idx] || 0.85;
        body.querySelector('#bubbleSizeReadout').textContent = `${val}×`;
        body.querySelectorAll('#bubbleSizeStops span').forEach((sp, i) => sp.classList.toggle('active', i === idx));
        store.update((st) => {
          st.bubble.size = val;
        });
      });

      body.querySelector('#chkShrinkIdle').addEventListener('change', (e) => {
        const on = e.target.checked;
        store.update((st) => {
          st.bubble.shrinkIdle = on;
        });
        body.querySelector('#chkShrinkDot').disabled = !on;
        body.querySelector('#chkShrinkSearch').disabled = !on;
      });

      body.querySelector('#chkShrinkDot').addEventListener('change', (e) => {
        store.update((st) => { st.bubble.shrinkDot = e.target.checked; });
      });

      body.querySelector('#chkShrinkSearch').addEventListener('change', (e) => {
        store.update((st) => { st.bubble.shrinkSearch = e.target.checked; });
      });

      body.querySelector('#chkWhisperMode').addEventListener('change', (e) => {
        store.update((st) => { st.bubble.whisperMode = e.target.checked; });
      });

      body.querySelector('#chkHaptics').addEventListener('change', (e) => {
        store.update((st) => { st.bubble.haptics = e.target.checked; });
      });

      body.querySelectorAll('[data-imode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          store.update((st) => { st.bubble.interactionMode = btn.dataset.imode; });
          body.querySelectorAll('[data-imode]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      body.querySelector('#openLangSheetBtn').addEventListener('click', () => this.openLanguagePickerSheet());

      body.querySelector('#openAndroidPermsBtn')?.addEventListener('click', () => {
        this.openRepairSheet();
      });

      body.querySelector('#simulateRepairBtn').addEventListener('click', () => {
        store.update((st) => { st.bubble.needsRepair = true; });
        this.closeSheet();
        this.showToast('Simulated connection drop — tap Flow Bubble to repair');
      });

      body.querySelector('#openFaceGuideFromSettingsBtn').addEventListener('click', () => {
        this.closeSheet();
        this.ensureTutorial().open(0);
      });

      body.querySelector('#replayOnboardingBtn').addEventListener('click', () => {
        this.closeSheet();
        store.update((st) => {
          st.onboardingDone = false;
          st.onboardingStep = 0;
        });
      });

      body.querySelectorAll('[data-theme-opt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          store.update((st) => { st.theme = btn.dataset.themeOpt; });
          body.querySelectorAll('[data-theme-opt]').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      body.querySelector('#chkZeroRetention').addEventListener('change', (e) => {
        store.update((st) => { st.privacy.zeroDataRetention = e.target.checked; });
      });

      body.querySelector('#chkUseGemini').addEventListener('change', (e) => {
        store.update((st) => {
          st.ai = st.ai || {};
          st.ai.useGemini = e.target.checked;
        });
      });

      body.querySelector('#geminiModelSelect').addEventListener('change', (e) => {
        store.update((st) => {
          st.ai = st.ai || {};
          st.ai.geminiModel = e.target.value;
        });
      });

      body.querySelector('#saveGeminiKeyBtn').addEventListener('click', () => {
        const keyVal = body.querySelector('#geminiApiKeyInput').value.trim();
        store.update((st) => {
          st.ai = st.ai || {};
          st.ai.geminiApiKey = keyVal;
          if (keyVal) st.ai.useGemini = true;
        });
        this.showToast(keyVal ? 'Gemini API key saved to localStorage' : 'Gemini key cleared (using Offline Polish)');
        this.openSettingsSheet();
      });

      body.querySelector('#chkAutoCopy').addEventListener('change', (e) => {
        store.update((st) => { st.bubble.autoCopy = e.target.checked; });
      });

      body.querySelector('#chkUseElevenLabs').addEventListener('change', (e) => {
        store.update((st) => {
          st.tts = st.tts || {};
          st.tts.useElevenLabs = e.target.checked;
        });
      });

      body.querySelector('#saveElevenLabsBtn').addEventListener('click', () => {
        const apiKey = body.querySelector('#elevenLabsKeyInput').value.trim();
        const voiceId = body.querySelector('#elevenLabsVoiceIdInput').value.trim() || '21m00Tcm4TlvDq8ikWAM';
        store.update((st) => {
          st.tts = st.tts || {};
          st.tts.elevenLabsApiKey = apiKey;
          st.tts.voiceId = voiceId;
          if (apiKey) st.tts.useElevenLabs = true;
        });
        this.showToast(apiKey ? 'ElevenLabs TTS settings saved' : 'Using browser SpeechSynthesis fallback', { iconName: 'volume' });
        this.openSettingsSheet();
      });

      body.querySelector('#resetDemoDataBtn').addEventListener('click', () => {
        store.resetAll();
        this.closeSheet();
        this.showToast('Demo data restored');
      });
    });
  }

  async triggerInstallPwa(event) {
    if (this.deferredInstallPrompt && event?.isTrusted) {
      try {
        await this.deferredInstallPrompt.prompt();
        const { outcome } = await this.deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          this.showToast('Installing VoxFlow PWA…', { iconName: 'check' });
          this.deferredInstallPrompt = null;
          return;
        }
      } catch {
        // Fall through cleanly to Install PWA guide sheet
      }
      this.deferredInstallPrompt = null;
    }

    const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone;
    this.openSheet('Install VoxFlow PWA', `
      <div class="card" style="display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <span class="badge badge-teal">${isStandalone ? 'Already Installed' : 'Offline-Ready PWA'}</span>
          <span class="font-mono" style="font-size:11.5px; color:var(--ink-muted);">Service Worker Ready</span>
        </div>
        <p style="font-size:13.5px; color:var(--ink-secondary); line-height:1.5;">
          ${isStandalone
            ? 'VoxFlow is running in standalone app mode on your device.'
            : 'Install VoxFlow directly to your Android or iOS home screen for full-screen standalone launch and offline caching.'}
        </p>
      </div>
      <div class="settings-group">
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">Android (Chrome / Edge / Brave)</div>
            <div class="settings-row-sub">Tap browser menu &rarr; Add to Home screen &rarr; Install</div>
          </div>
        </div>
        <div class="settings-row">
          <div class="settings-row-info">
            <div class="settings-row-title">iPhone / iPad (Safari)</div>
            <div class="settings-row-sub">Tap Share &rarr; Add to Home Screen</div>
          </div>
        </div>
      </div>
      <button class="btn btn-primary btn-block" id="closePwaGuideBtn">Got it</button>
    `, (body) => {
      body.querySelector('#closePwaGuideBtn').addEventListener('click', () => this.closeSheet());
    });
  }

  openApkDownloadSheet() {
    this.openSheet('Download Android APK', `
      <div class="card" style="display:flex; flex-direction:column; gap:10px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <span class="badge badge-lilac">${esc(APK_RELEASE_INFO.version)}</span>
          <span class="font-mono" style="font-size:11.5px; color:var(--ink-muted);">${esc(APK_RELEASE_INFO.size)} • ${esc(APK_RELEASE_INFO.minAndroid)}</span>
        </div>
        <div style="font-weight:700; font-size:15px;">VoxFlow Native Android Bridge</div>
        <p style="font-size:13px; color:var(--ink-secondary); line-height:1.5;">
          Includes system-wide Android Accessibility Service &amp; Display-Over-Other-Apps floating Flow Pill outside browser sandboxes. Ready for your GitHub Releases APK artifact URL.
        </p>
        <div style="padding:9px 11px; border-radius:var(--radius-sm); background:var(--bg-surface-muted); font-family:var(--font-mono); font-size:11px; color:var(--ink-secondary); word-break:break-all;">
          ${esc(APK_RELEASE_INFO.downloadUrl)}
        </div>
      </div>
      <a class="btn btn-primary btn-block" href="${esc(APK_RELEASE_INFO.downloadUrl)}" target="_blank" rel="noopener noreferrer" id="directApkDownloadLink">
        ${icon('androidApk')}
        <span>Download Latest APK (${esc(APK_RELEASE_INFO.version)})</span>
      </a>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <button class="btn btn-secondary btn-sm" id="copyApkUrlBtn">${icon('copy')}<span>Copy APK URL</span></button>
        <a class="btn btn-soft btn-sm" href="${esc(APK_RELEASE_INFO.releasesUrl)}" target="_blank" rel="noopener noreferrer">GitHub Releases</a>
      </div>
    `, (body) => {
      body.querySelector('#copyApkUrlBtn').addEventListener('click', () => {
        navigator.clipboard?.writeText(APK_RELEASE_INFO.downloadUrl).catch(() => {});
        this.showToast('GitHub Releases APK URL copied');
      });
    });
  }
}
