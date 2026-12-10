/* ==========================================================================
   VoxFlow PWA Entry Bootstrap
   - Initializes reactive Store, FlowBubbleController, VoxUI, and VoxTutorial
   - Wires Native Capacitor / Android WebView bridge with PWA fallbacks
   - Registers Service Worker & PWA Install Prompt
   - Handles URL App Shortcuts (?tab=notes, ?action=dictate) & Web Share Target
   ========================================================================== */

import { FlowBubbleController } from './bubble.js';
import { icon } from './icons.js';
import { nativeBridge } from './native-bridge.js';
import { polishTranscript } from './polisher.js';
import { store } from './storage.js';
import { VoxTutorial } from './tutorial.js';
import { VoxUI } from './ui.js';

if (typeof window !== 'undefined') {
  window.VoxFlowNative = nativeBridge;
}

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

function syncNativeBubbleConfig(state) {
  const s = state || store.getState();
  const b = s.bubble || {};
  const ai = s.ai || {};
  const resolvedTheme = document.documentElement?.dataset?.theme || s.theme || 'light';

  nativeBridge.syncBubbleConfig({
    enabled: Boolean(b.enabled),
    size: b.size ?? 0.85,
    whisperMode: Boolean(b.whisperMode),
    shrinkIdle: Boolean(b.shrinkIdle),
    shrinkDot: Boolean(b.shrinkDot),
    shrinkSearch: Boolean(b.shrinkSearch),
    interactionMode: b.interactionMode || 'both',
    haptics: Boolean(b.haptics),
    autoCopy: b.autoCopy !== false,
    xEdge: b.xEdge || 'right',
    yRatio: b.yRatio ?? 0.72,
    lang: s.languages?.[0] || 'en-US',
    theme: resolvedTheme,
    activeContextPill: s.activeContextPill || 'clean',
    styles: s.styles || {},
    dictionary: s.dictionary || [],
    snippets: s.snippets || [],
    zeroDataRetention: Boolean(s.privacy?.zeroDataRetention),
    ai: {
      useGemini: Boolean(ai.useGemini),
      geminiApiKey: String(ai.geminiApiKey || ''),
      geminiModel: ai.geminiModel || 'gemini-2.5-flash'
    }
  });
}

function forwardAmplitudeToTutorial(tutorial, metrics) {
  if (!tutorial || !metrics || typeof tutorial.setVoiceAmplitude !== 'function') return;

  let level = null;
  if (typeof metrics.amplitude === 'number') {
    level = metrics.amplitude;
  } else if (typeof metrics.level === 'number') {
    level = metrics.level;
  } else if (typeof metrics.voiceAmplitude === 'number') {
    level = metrics.voiceAmplitude;
  } else if (Array.isArray(metrics.bars) && metrics.bars.length) {
    const avg = metrics.bars.reduce((sum, val) => sum + Number(val || 0), 0) / metrics.bars.length;
    level = Math.max(0, Math.min(1, avg / 24));
  }

  if (level !== null && Number.isFinite(level)) {
    tutorial.setVoiceAmplitude(level);
  }
}

function wireNativeBridge(bubble) {
  // Defensive wrapper so Float Pill routes to Android System Overlay when native plugin exists,
  // while deferring cleanly if FlowBubbleController itself integrates nativeBridge directly.
  if (
    typeof bubble.toggleFloatPill === 'function' &&
    !bubble.toggleFloatPill.isNativeAware &&
    !('nativeBridge' in bubble)
  ) {
    const originalToggleFloatPill = bubble.toggleFloatPill.bind(bubble);
    let nativeOverlayActive = false;

    const enhancedToggleFloatPill = async (...args) => {
      const caps = nativeBridge.getCapabilities();
      if (caps.hasOverlayPlugin) {
        const s = store.getState();
        const nextEnabled = !nativeOverlayActive;
        const res = await nativeBridge.toggleFloatingOverlay(nextEnabled, {
          size: s.bubble?.size ?? 0.85,
          whisperMode: Boolean(s.bubble?.whisperMode),
          lang: s.languages?.[0] || 'en-US',
          theme: document.documentElement?.dataset?.theme || s.theme || 'light'
        });

        if (res?.handledNatively) {
          nativeOverlayActive = Boolean(res.active);
          if (res.permissionRequired) {
            showToast('Grant Display Over Other Apps permission in Android Settings', {
              iconName: 'alertTriangle'
            });
          } else {
            showToast(
              nativeOverlayActive ? 'Android Floating Overlay active' : 'Android Floating Overlay paused',
              { iconName: 'pip' }
            );
          }
          return res;
        }
      }
      return originalToggleFloatPill(...args);
    };

    enhancedToggleFloatPill.isNativeAware = true;
    bubble.toggleFloatPill = enhancedToggleFloatPill;
  }

  syncNativeBubbleConfig(store.getState());

  nativeBridge.subscribeNativeEvents({
    onOverlayDictateStart: (detail = {}) => {
      bubble.nativeOverlayActive = true;
      bubble.syncFloatButtonsUI?.();
      if (!detail.fromService) {
        bubble.startRecording();
      }
    },
    onOverlayDictateStop: (detail = {}) => {
      if (detail.active === false) {
        bubble.nativeOverlayActive = false;
        bubble.syncFloatButtonsUI?.();
      }
      if (!detail.fromService) {
        bubble.stopAndProcess();
      }
    },
    onOverlayTranscript: async (detail = {}) => {
      const rawText = String(detail.rawText || detail.text || '').trim();
      if (!rawText && !detail.polished) return;

      const cur = store.getState();
      const result = detail.polished
        ? {
            raw: rawText || detail.polished,
            polished: String(detail.polished).trim(),
            cleanupHtml: detail.cleanupHtml || String(detail.polished).trim(),
            removedFillersCount: Number(detail.removedFillersCount) || 0,
            rephrasesFixedCount: Number(detail.rephrasesFixedCount) || 0,
            wordCount: Number(detail.wordCount) || String(detail.polished).trim().split(/\s+/).filter(Boolean).length,
            wpm: Number(detail.wpm) || 145,
            tone: detail.tone || 'neutral'
          }
        : polishTranscript(rawText, {
            styles: cur.styles,
            dictionary: cur.dictionary,
            snippets: cur.snippets,
            category: detail.category || 'other',
            durationSec: Number(detail.durationSec) || 4
          });

      if (!result.polished) return;

      store.update((st) => {
        if (!st.privacy?.zeroDataRetention) {
          st.transcripts.unshift({
            id: `t_overlay_${Date.now()}`,
            appId: detail.appId || 'android-overlay',
            appName: detail.appName || 'Android Overlay',
            appColor: '#034F46',
            category: detail.category || 'other',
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
        }
        st.user.totalWords += result.wordCount;
        st.user.weeklyWordsUsed += result.wordCount;
        st.user.lastSyncedAt = Date.now();
      }, 'dictation-committed');

      if (detail.alreadyInjected) {
        return;
      }

      const injected = await nativeBridge.injectText(result.polished, {
        autoCopy: cur.bubble?.autoCopy !== false,
        packageName: detail.packageName || ''
      });
      showToast(
        injected.method === 'accessibility'
          ? 'Injected into active Android app'
          : 'Overlay transcript copied to clipboard',
        { iconName: injected.method === 'accessibility' ? 'check' : 'copy' }
      );
    },
    onPermissionChange: (perms = {}) => {
      store.update((s) => {
        if (typeof perms.overlay === 'boolean') s.permissions.overlay = perms.overlay;
        if (typeof perms.accessibility === 'boolean') s.permissions.accessibility = perms.accessibility;
        if (typeof perms.microphone === 'boolean') s.permissions.microphone = perms.microphone;
        if (typeof perms.batteryUnrestricted === 'boolean') {
          s.permissions.batteryUnrestricted = perms.batteryUnrestricted;
        }
        if (typeof perms.overlay === 'boolean' || typeof perms.accessibility === 'boolean') {
          s.bubble.needsRepair = !(s.permissions.overlay && s.permissions.accessibility);
        }
      }, 'native-permissions');
      if (typeof perms.overlayActive === 'boolean') {
        bubble.nativeOverlayActive = perms.overlayActive;
        bubble.syncFloatButtonsUI?.();
      }
    }
  });

  const refreshNativeStatus = () => {
    if (!nativeBridge.isNative()) return;
    Promise.all([
      nativeBridge.checkOverlayPermission(),
      nativeBridge.checkAccessibilityPermission(),
      nativeBridge.checkMicrophonePermission(),
      nativeBridge.checkBatteryOptimization(),
      nativeBridge.isOverlayActive()
    ]).then(([overlayPerm, accPerm, micPerm, batPerm, overlayRunning]) => {
      bubble.nativeOverlayActive = Boolean(overlayRunning);
      bubble.syncFloatButtonsUI?.();

      store.update((s) => {
        if (overlayPerm.native) s.permissions.overlay = Boolean(overlayPerm.granted);
        if (accPerm.native) s.permissions.accessibility = Boolean(accPerm.granted);
        if (micPerm.native) s.permissions.microphone = Boolean(micPerm.granted);
        if (batPerm.native) s.permissions.batteryUnrestricted = Boolean(batPerm.granted);
        if (overlayPerm.native || accPerm.native) {
          s.bubble.needsRepair = !(s.permissions.overlay && s.permissions.accessibility);
        }
      }, 'native-permissions');
    }).catch(() => {
      // Ignore native startup permission check errors
    });
  };

  if (nativeBridge.isNative()) {
    refreshNativeStatus();
    window.addEventListener('focus', refreshNativeStatus);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshNativeStatus();
    });
  }
}

function handleIncomingUrlParams(bubble, ui) {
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
}

function registerServiceWorker() {
  if (nativeBridge.isNative()) return;
  if (!('serviceWorker' in navigator)) return;
  const doRegister = () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker registration skipped:', err);
    });
  };
  if (document.readyState === 'complete') {
    doRegister();
  } else {
    window.addEventListener('load', doRegister);
  }
}

function init() {
  let ui;
  let tutorial;

  const bubble = new FlowBubbleController({
    onToast: showToast,
    onOpenRepair: () => ui?.openRepairSheet(),
    onLiveMetrics: (metrics) => {
      ui?.updateLiveMetrics(metrics);
      forwardAmplitudeToTutorial(tutorial, metrics);
    },
    onAmplitude: (level) => {
      tutorial?.setVoiceAmplitude?.(level);
    },
    onLiveCleanup: (live, rawText) => ui?.updateLiveCleanupCard(live, rawText),
    onDictationComplete: (result) => {
      ui?.updateLiveCleanupCard(
        {
          html: result.cleanupHtml,
          removedFillersCount: result.removedFillersCount,
          rephrasesFixedCount: result.rephrasesFixedCount
        },
        result.raw
      );
      if (
        result?.polished &&
        nativeBridge.getCapabilities().hasAccessibilityPlugin &&
        !('nativeBridge' in bubble)
      ) {
        nativeBridge.injectText(result.polished, {
          autoCopy: store.getState().bubble?.autoCopy !== false
        });
      }
    }
  });

  ui = new VoxUI(bubble, showToast);
  tutorial = new VoxTutorial({
    bubble,
    ui,
    showToast,
    onComplete: () => {
      ui?.renderAll?.('tutorial-complete');
    }
  });

  if (typeof ui.setTutorial === 'function') {
    ui.setTutorial(tutorial);
  }

  wireNativeBridge(bubble);
  ui.renderAll();

  const bindOpenGuideBtn = () => {
    const openGuideBtn = document.getElementById('openGuideBtn');
    if (openGuideBtn && !openGuideBtn.dataset.guideBound) {
      openGuideBtn.dataset.guideBound = 'true';
      openGuideBtn.addEventListener('click', () => tutorial.open(0));
    }
  };
  bindOpenGuideBtn();

  // Re-render smoothly on store updates and sync native bridge config
  store.subscribe((state, reason) => {
    syncNativeBubbleConfig(state);
    if (reason === 'bubble-position') return;
    ui.renderAll(reason);
    bindOpenGuideBtn();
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
      const viewport = document.getElementById('appViewport');
      if (viewport) viewport.scrollTop = 0;
    });
  });

  // Top Bar Actions
  document.getElementById('openSettingsBtn')?.addEventListener('click', () => ui.openSettingsSheet());
  document.getElementById('planStatusPill')?.addEventListener('click', () => ui.openSettingsSheet());
  document.getElementById('topbarFloatBtn')?.addEventListener('click', () => bubble.toggleFloatPill());
  document.getElementById('themeToggleBtn')?.addEventListener('click', () => {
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
      syncNativeBubbleConfig(store.getState());
    }
  });

  handleIncomingUrlParams(bubble, ui);

  // Open guided tutorial cleanly after initial layout frame settles
  requestAnimationFrame(() => {
    setTimeout(() => {
      tutorial.maybeAutoOpenOnFirstVisit();
    }, 120);
  });

  // PWA Install Prompt wired directly to Dual-Action Hero "Install PWA" button
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    ui.setDeferredInstallPrompt(e);
  });

  registerServiceWorker();
}

document.addEventListener('DOMContentLoaded', init);
