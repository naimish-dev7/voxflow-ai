/* ==========================================================================
   VoxFlow PWA Entry Bootstrap
   - Initializes reactive Store, FlowBubbleController, and VoxUI
   - Registers Service Worker & PWA Install Prompt
   - Handles URL App Shortcuts (?tab=notes, ?action=dictate)
   ========================================================================== */

import { FlowBubbleController } from './bubble.js';
import { icon } from './icons.js';
import { polishTranscript } from './polisher.js';
import { store } from './storage.js';
import { VoxUI } from './ui.js';

let toastTimer = null;

function showToast(message, opts = {}) {
  const banner = document.getElementById('toastBanner');
  const iconEl = document.getElementById('toastIcon');
  const msgEl = document.getElementById('toastMessage');
  const actionBtn = document.getElementById('toastActionBtn');

  if (!banner || !msgEl || !actionBtn) return;

  clearTimeout(toastTimer);
  if (iconEl) {
    iconEl.innerHTML = icon(opts.iconName || 'check');
  }
  msgEl.textContent = message;

  if (opts.actionLabel && typeof opts.onAction === 'function') {
    actionBtn.textContent = opts.actionLabel;
    actionBtn.hidden = false;
    actionBtn.onclick = () => {
      banner.classList.remove('visible');
      opts.onAction();
    };
  } else {
    actionBtn.hidden = true;
    actionBtn.onclick = null;
  }

  banner.classList.add('visible');
  toastTimer = setTimeout(() => {
    banner.classList.remove('visible');
  }, opts.actionLabel ? 5500 : 2800);
}

function init() {
  let ui;

  const bubble = new FlowBubbleController({
    onToast: showToast,
    onOpenRepair: () => ui?.openRepairSheet(),
    onLiveMetrics: (metrics) => ui?.updateLiveMetrics(metrics),
    onLiveCleanup: (live, rawText) => ui?.updateLiveCleanupCard(live, rawText),
    onDictationComplete: (result) => {
      ui?.updateLiveCleanupCard(
        { html: result.cleanupHtml, removedFillersCount: result.removedFillersCount, rephrasesFixedCount: result.rephrasesFixedCount },
        result.raw
      );
    }
  });

  ui = new VoxUI(bubble, showToast);
  ui.renderAll();

  // Re-render smoothly on store updates
  store.subscribe((state, reason) => {
    if (reason === 'bubble-position') return;
    ui.renderAll(reason);
  });

  // Track global focus across inputs so search-field shrink works automatically
  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      bubble.registerFocusedInput(target);
    }
  });

  // Bottom Navigation Tabs
  document.querySelectorAll('.nav-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      store.update((s) => {
        s.activeTab = tab;
      }, 'tab-switch');
      document.getElementById('appViewport').scrollTop = 0;
    });
  });

  // Top Bar Actions
  document.getElementById('openSettingsBtn').addEventListener('click', () => ui.openSettingsSheet());
  document.getElementById('planStatusPill').addEventListener('click', () => ui.openSettingsSheet());
  document.getElementById('topbarFloatBtn')?.addEventListener('click', () => bubble.toggleFloatPill());
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    const resolvedDark = document.documentElement.dataset.theme === 'dark';
    store.update((s) => {
      s.theme = resolvedDark ? 'light' : 'dark';
    });
  });

  // Desktop Studio Showcase Controls
  document.getElementById('desktopTrySandboxBtn')?.addEventListener('click', () => {
    store.update((s) => { s.onboardingDone = true; });
    ui.openSandbox('whatsapp');
  });

  document.getElementById('desktopToggleThemeBtn')?.addEventListener('click', () => {
    store.update((s) => {
      s.theme = s.theme === 'dark' ? 'light' : 'dark';
    });
  });

  // System theme change listener
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (store.getState().theme === 'system') {
      ui.applyTheme('system');
    }
  });

  // Parse incoming URL parameters (Web Share Target + App Shortcuts)
  const params = new URLSearchParams(window.location.search);

  // Handle PWA Web Share Target (?shared=1&title=...&text=...&url=...)
  if (params.get('shared') === '1') {
    const sharedParts = [params.get('title'), params.get('text'), params.get('url')]
      .map((v) => (v || '').trim())
      .filter(Boolean);
    if (sharedParts.length) {
      const rawShared = sharedParts.join(' ');
      const cur = store.getState();
      const result = polishTranscript(rawShared, {
        styles: cur.styles,
        dictionary: cur.dictionary,
        snippets: cur.snippets,
        category: 'other',
        durationSec: 4
      });
      store.update((st) => {
        st.onboardingDone = true;
        st.activeTab = 'home';
        st.transcripts.unshift({
          id: `t_share_${Date.now()}`,
          appId: 'share',
          appName: 'Android Share',
          appColor: '#034F46',
          category: 'other',
          tone: result.tone,
          raw: result.raw,
          polished: result.polished,
          cleanupHtml: result.cleanupHtml,
          removedFillersCount: result.removedFillersCount,
          rephrasesFixedCount: result.rephrasesFixedCount,
          wordCount: result.wordCount,
          wpm: result.wpm,
          createdAt: Date.now()
        });
      });
      setTimeout(() => showToast('Shared text polished & saved'), 280);
    }
  }

  // Handle PWA Manifest App Shortcuts (?tab=... & ?action=...)
  const tabParam = params.get('tab');
  const actionParam = params.get('action');

  if (tabParam && ['home', 'dictionary', 'snippets', 'style', 'notes'].includes(tabParam)) {
    store.update((s) => {
      s.onboardingDone = true;
      s.activeTab = tabParam;
    });
  }
  if (actionParam === 'dictate') {
    store.update((s) => { s.onboardingDone = true; });
    setTimeout(() => bubble.startRecording(), 350);
  } else if (actionParam === 'new-note' && tabParam === 'notes') {
    setTimeout(() => ui.toggleNoteRecording(), 350);
  }

  // PWA Install Prompt wired directly to Dual-Action Hero "Install PWA" button
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    ui.setDeferredInstallPrompt(e);
  });

  // Register Service Worker for Offline PWA & Vercel Readiness
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
    });
  }
}

document.addEventListener('DOMContentLoaded', init);
