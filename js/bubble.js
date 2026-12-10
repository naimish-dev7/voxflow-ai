/* ==========================================================================
   VoxFlow Floating Flow Bubble Controller
   Implements 100% of Wispr Flow's Android Floating Bubble mechanics:
   - Draggable overlay with smooth edge snap (left/right)
   - 4 discrete scale stops (0.7x, 0.85x, 1.0x, 1.15x)
   - 5s inactivity shrink + optional "Shrink to a dot"
   - Instant shrink when focused inside search fields
   - Tap-to-talk AND press-and-hold-to-talk
   - Cancel (x), Processing tap-to-cancel, Repair warning state
   - Direct text insertion into focused field + 5.5s Undo toast
   ========================================================================== */

import { CONTEXT_PILLS } from './data.js';
import { store } from './storage.js';
import { icon } from './icons.js';
import { nativeBridge } from './native-bridge.js';
import { buildLiveCleanupPreview, polishWithOptionalGemini } from './polisher.js';
import { VoiceEngine } from './voice.js';

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export class FlowBubbleController {
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.voice = new VoiceEngine();
    this.nativeBridge = nativeBridge;
    this.nativeOverlayActive = false;

    this.layerEl = document.getElementById('flowBubbleLayer');
    this.anchorEl = document.getElementById('flowBubbleAnchor');
    this.scalerEl = document.getElementById('flowBubbleScaler');
    this.bubbleEl = document.getElementById('flowBubble');
    this.captionEl = document.getElementById('bubbleLiveCaption');
    this.captionTextEl = document.getElementById('bubbleLiveCaptionText');
    this.captionBadgeEl = document.getElementById('bubbleCleaningBadge');
    this.captionStatsEl = document.getElementById('bubbleCaptionStats');
    this.timerEl = document.getElementById('bubbleTimer');
    this.whisperBadgeEl = document.getElementById('bubbleWhisperBadge');
    this.repairDotEl = document.getElementById('bubbleRepairDot');
    this.waveformBars = Array.from(document.querySelectorAll('#bubbleWaveform .wf-bar'));

    this.state = 'idle'; // 'idle' | 'recording' | 'processing' | 'repair'
    this.idleTimer = null;
    this.isShrunk = false;
    this.isSearchFocused = false;
    this.activeTargetEl = null;
    this.activeContext = {
      appId: 'voxflow',
      appName: 'VoxFlow',
      appColor: '#034F46',
      category: 'other'
    };

    // Drag & gesture state
    this.isDragging = false;
    this.dragMoved = false;
    this.pointerStart = { x: 0, y: 0, left: 0, top: 0 };
    this.holdTimer = null;
    this.startedViaHold = false;
    this.processingTimer = null;
    this.morphHideTimer = null;
    this.pendingUndo = null;
    this.pipWindow = null;
    this.pipRefs = null;
    this.isMiniCapsule = false;

    this.bindEvents();
    this.syncFromStore();
    this.scheduleIdleShrink();

    store.subscribe(() => this.syncFromStore());
    window.addEventListener('resize', () => this.applyAnchoredPosition());
  }

  haptic(ms = 12) {
    if (!store.getState().bubble.haptics || typeof navigator?.vibrate !== 'function') return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore browser haptic intervention errors
    }
  }

  setTargetContext(context = {}) {
    this.activeContext = {
      appId: context.appId || 'voxflow',
      appName: context.appName || 'VoxFlow',
      appColor: context.appColor || '#034F46',
      category: context.category || 'other',
      demoSpeech: context.demoSpeech || ''
    };
  }

  registerFocusedInput(el) {
    if (!el) return;
    if (el.dataset.dictationIgnore === 'true') return;
    this.activeTargetEl = el;
    const isSearch = el.type === 'search' || el.dataset.searchField === 'true';
    this.isSearchFocused = isSearch;
    if (isSearch && store.getState().bubble.shrinkIdle && store.getState().bubble.shrinkSearch) {
      this.setShrunk(true);
    } else if (!isSearch && this.state === 'idle') {
      this.wakeFromShrink();
    }
  }

  clearFocusedInputIfDetached() {
    if (this.activeTargetEl && !document.body.contains(this.activeTargetEl)) {
      this.activeTargetEl = null;
      this.isSearchFocused = false;
    }
  }

  syncFromStore() {
    const s = store.getState();
    const b = s.bubble;

    this.scalerEl.style.setProperty('--bubble-scale', String(b.size || 0.85));
    this.anchorEl.classList.toggle('is-hidden', !b.enabled);
    this.whisperBadgeEl.hidden = !b.whisperMode || this.state === 'recording';
    this.voice.setWhisperMode(b.whisperMode);

    const capsuleMeta = document.getElementById('miniCapsuleMeta');
    if (capsuleMeta) {
      capsuleMeta.textContent = `${s.languages[0]} • ${b.whisperMode ? 'Whisper +Gain' : 'Auto-copies on Confirm'}`;
    }

    if (b.needsRepair && this.state === 'idle') {
      this.setBubbleVisualState('repair');
    } else if (!b.needsRepair && this.state === 'repair') {
      this.setBubbleVisualState('idle');
    }

    if (!b.shrinkIdle) {
      this.setShrunk(false);
    } else {
      this.bubbleEl.classList.toggle('is-dot', Boolean(b.shrinkDot) && this.isShrunk);
    }

    this.applyAnchoredPosition();
  }

  applyAnchoredPosition() {
    if (!this.layerEl || !this.anchorEl) return;
    const rect = this.layerEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const b = store.getState().bubble;
    const bw = this.anchorEl.offsetWidth || 60;
    const bh = this.anchorEl.offsetHeight || 60;
    const margin = 14;

    const top = Math.max(72, Math.min(rect.height - bh - 86, rect.height * (b.yRatio ?? 0.72)));
    const left = b.xEdge === 'left' ? margin : Math.max(margin, rect.width - bw - margin);

    this.anchorEl.style.left = `${left}px`;
    this.anchorEl.style.top = `${top}px`;
  }

  setShrunk(shrunk) {
    const b = store.getState().bubble;
    if (shrunk && !b.shrinkIdle) shrunk = false;
    this.isShrunk = shrunk;
    this.bubbleEl.classList.toggle('is-shrunk', shrunk);
    this.bubbleEl.classList.toggle('is-dot', shrunk && Boolean(b.shrinkDot));
  }

  wakeFromShrink() {
    this.setShrunk(false);
    this.scheduleIdleShrink();
  }

  scheduleIdleShrink() {
    clearTimeout(this.idleTimer);
    const b = store.getState().bubble;
    if (!b.shrinkIdle || this.state !== 'idle') return;
    this.idleTimer = setTimeout(() => {
      if (this.state === 'idle' && store.getState().bubble.shrinkIdle) {
        this.setShrunk(true);
      }
    }, 5000);
  }

  setBubbleVisualState(nextState) {
    this.state = nextState;
    this.bubbleEl.dataset.state = nextState;

    const idleGlyph = document.getElementById('bubbleIdleGlyph');
    const recCancel = document.getElementById('bubbleCancelBtn');
    const recCenter = document.getElementById('bubbleLiveCenter');
    const recDone = document.getElementById('bubbleDoneBtn');
    const procView = document.getElementById('bubbleProcessingView');
    const repairIcon = document.getElementById('bubbleRepairIcon');

    idleGlyph.hidden = nextState !== 'idle';
    recCancel.hidden = nextState !== 'recording';
    recCenter.hidden = nextState !== 'recording';
    recDone.hidden = nextState !== 'recording';
    procView.hidden = nextState !== 'processing';
    repairIcon.hidden = nextState !== 'repair';
    this.repairDotEl.hidden = nextState !== 'repair';

    if (nextState !== 'idle') {
      this.setShrunk(false);
      clearTimeout(this.idleTimer);
    } else {
      this.scheduleIdleShrink();
    }

    const isDockedBottom = nextState === 'recording' || nextState === 'processing';
    this.anchorEl.classList.toggle('is-bottom-docked', isDockedBottom);
    if (isDockedBottom) {
      const sandboxOpen = document.getElementById('sandboxOverlay')?.classList.contains('open');
      const onboardingOpen = !document.getElementById('onboardingOverlay')?.classList.contains('hidden');
      const tutorialOpen = !document.getElementById('tutorialOverlay')?.classList.contains('hidden');
      if (tutorialOpen) {
        this.anchorEl.style.bottom = 'calc(76px + var(--safe-bottom))';
      } else if (sandboxOpen || onboardingOpen) {
        this.anchorEl.style.bottom = '108px';
      } else {
        this.anchorEl.style.bottom = 'calc(var(--bottomnav-height) + 18px + var(--safe-bottom))';
      }
    } else {
      this.anchorEl.style.bottom = '';
    }

    this.whisperBadgeEl.hidden = !store.getState().bubble.whisperMode || nextState === 'recording';

    // Ensure expanded recording capsule fits comfortably inside frame bounds
    requestAnimationFrame(() => this.keepWithinBounds());
  }

  keepWithinBounds() {
    if (this.anchorEl.classList.contains('is-bottom-docked')) {
      if (this.captionEl) {
        this.captionEl.style.left = '50%';
        this.captionEl.style.right = 'auto';
        this.captionEl.style.transform = '';
      }
      return;
    }

    const rect = this.layerEl.getBoundingClientRect();
    const bw = this.anchorEl.offsetWidth || 60;
    const bh = this.anchorEl.offsetHeight || 60;
    const curLeft = parseFloat(this.anchorEl.style.left) || 14;
    const curTop = parseFloat(this.anchorEl.style.top) || rect.height * 0.72;
    const clampedLeft = Math.max(12, Math.min(rect.width - bw - 12, curLeft));
    const clampedTop = Math.max(70, Math.min(rect.height - bh - 82, curTop));
    this.anchorEl.style.left = `${clampedLeft}px`;
    this.anchorEl.style.top = `${clampedTop}px`;
  }

  bindEvents() {
    const cancelBtn = document.getElementById('bubbleCancelBtn');
    const doneBtn = document.getElementById('bubbleDoneBtn');

    cancelBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cancelRecording();
    });

    doneBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    doneBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stopAndProcess();
    });

    document.getElementById('expandFromCapsuleBtn')?.addEventListener('click', () => this.exitFloatMode());

    this.anchorEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
  }

  onPointerDown(e) {
    if (e.target.closest('.bubble-ctrl-btn')) return;

    // Processing tap cancels processing (matching Wispr Flow Android spec)
    if (this.state === 'processing') {
      this.cancelProcessing();
      return;
    }

    if (this.state === 'repair') {
      this.haptic(14);
      this.hooks.onOpenRepair?.();
      return;
    }

    this.wakeFromShrink();
    this.isDragging = true;
    this.dragMoved = false;
    this.startedViaHold = false;

    const currentLeft = parseFloat(this.anchorEl.style.left) || 0;
    const currentTop = parseFloat(this.anchorEl.style.top) || 0;
    this.pointerStart = {
      x: e.clientX,
      y: e.clientY,
      left: currentLeft,
      top: currentTop
    };

    const mode = store.getState().bubble.interactionMode;
    if (this.state === 'idle' && (mode === 'hold' || mode === 'both')) {
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => {
        if (!this.dragMoved && this.isDragging && this.state === 'idle') {
          this.startedViaHold = true;
          this.isDragging = false;
          this.startRecording();
        }
      }, 280);
    }
  }

  onPointerMove(e) {
    if (!this.isDragging) return;
    const dx = e.clientX - this.pointerStart.x;
    const dy = e.clientY - this.pointerStart.y;
    if (Math.hypot(dx, dy) > 7) {
      this.dragMoved = true;
      clearTimeout(this.holdTimer);
      this.anchorEl.classList.add('is-dragging');
    }
    if (!this.dragMoved) return;

    const rect = this.layerEl.getBoundingClientRect();
    const bw = this.anchorEl.offsetWidth || 60;
    const bh = this.anchorEl.offsetHeight || 60;
    const nextLeft = Math.max(8, Math.min(rect.width - bw - 8, this.pointerStart.left + dx));
    const nextTop = Math.max(66, Math.min(rect.height - bh - 78, this.pointerStart.top + dy));

    this.anchorEl.style.left = `${nextLeft}px`;
    this.anchorEl.style.top = `${nextTop}px`;
  }

  onPointerUp() {
    clearTimeout(this.holdTimer);

    if (this.startedViaHold && this.state === 'recording') {
      this.startedViaHold = false;
      this.stopAndProcess();
      return;
    }

    if (!this.isDragging) return;
    this.isDragging = false;
    this.anchorEl.classList.remove('is-dragging');

    if (this.dragMoved) {
      // Snap to nearest horizontal edge & save ratio
      const rect = this.layerEl.getBoundingClientRect();
      const bw = this.anchorEl.offsetWidth || 60;
      const curLeft = parseFloat(this.anchorEl.style.left) || 0;
      const curTop = parseFloat(this.anchorEl.style.top) || 0;
      const xEdge = curLeft + bw / 2 < rect.width / 2 ? 'left' : 'right';
      const yRatio = Math.max(0.14, Math.min(0.84, curTop / rect.height));
      store.update((s) => {
        s.bubble.xEdge = xEdge;
        s.bubble.yRatio = Number(yRatio.toFixed(3));
      }, 'bubble-position');
      return;
    }

    // Clean Tap interaction
    if (this.state === 'idle') {
      const mode = store.getState().bubble.interactionMode;
      if (mode === 'hold') {
        this.hooks.onToast?.('Press and hold Flow Bubble to speak');
      } else {
        this.startRecording();
      }
    } else if (this.state === 'recording') {
      this.stopAndProcess();
    }
  }

  async startRecording(opts = {}) {
    const s = store.getState();
    if (s.bubble.needsRepair) {
      this.hooks.onOpenRepair?.();
      return;
    }

    clearTimeout(this.processingTimer);
    clearTimeout(this.morphHideTimer);
    this.clearFocusedInputIfDetached();
    this.haptic(15);
    this.setBubbleVisualState('recording');
    this.timerEl.textContent = '0:00';
    this.captionEl.dataset.phase = 'cleaning';
    this.captionTextEl.classList.remove('is-morphing-out');
    if (this.captionBadgeEl) {
      this.captionBadgeEl.innerHTML = `${icon('wand')}<span>CLEANING IT UP</span>`;
    }
    this.captionTextEl.textContent = opts.forceSimulated
      ? 'Voice Demo listening…'
      : 'Listening — speak naturally…';
    if (this.captionStatsEl) {
      this.captionStatsEl.textContent = s.bubble.whisperMode ? 'Whisper' : this.activeContext.appName;
    }
    this.captionEl.classList.add('visible');
    this.keepWithinBounds();

    const primaryLang = s.languages[0] || 'en-US';
    const activePill = CONTEXT_PILLS.find((p) => p.id === s.activeContextPill) || CONTEXT_PILLS[0];
    const simFallbackText = opts.simulatedText || this.activeContext.demoSpeech || activePill.demoSpeech || '';

    await this.voice.start({
      lang: primaryLang,
      whisperMode: s.bubble.whisperMode,
      forceSimulated: Boolean(opts.forceSimulated),
      simulatedText: simFallbackText,
      onWaveform: (bars) => {
        for (let i = 0; i < this.waveformBars.length; i += 1) {
          this.waveformBars[i].style.height = `${bars[i] || 6}px`;
        }
        if (this.pipRefs?.bars) {
          for (let i = 0; i < this.pipRefs.bars.length; i += 1) {
            this.pipRefs.bars[i].style.height = `${bars[i] || 6}px`;
          }
        }
      },
      onAmplitude: (level) => {
        this.hooks.onAmplitude?.(level);
      },
      onTick: (sec) => {
        const m = Math.floor(sec / 60);
        const rem = sec % 60;
        const formatted = `${m}:${String(rem).padStart(2, '0')}`;
        this.timerEl.textContent = formatted;
        if (this.pipRefs?.timer) this.pipRefs.timer.textContent = formatted;
      },
      onInterim: (text, isSim) => {
        const current = store.getState();
        const live = buildLiveCleanupPreview(text, {
          styles: current.styles,
          dictionary: current.dictionary
        });
        if (live.html) {
          this.captionTextEl.innerHTML = live.html;
          if (this.pipRefs?.diffBody) this.pipRefs.diffBody.innerHTML = live.html;
        } else {
          this.captionTextEl.textContent = 'Listening…';
        }
        const elapsedMin = Math.max(0.05, (Date.now() - this.voice.startTime) / 60000);
        const liveWords = text ? text.trim().split(/\s+/).filter(Boolean).length : 0;
        const liveWpm = liveWords > 1 ? Math.min(240, Math.max(95, Math.round(liveWords / elapsedMin))) : current.user.avgWpm;
        const totalEdits = live.removedFillersCount + live.rephrasesFixedCount;
        const statText = totalEdits > 0
          ? `${totalEdits} cleaned • ${liveWpm} WPM`
          : `${isSim ? 'Demo Voice' : this.activeContext.appName} • ${liveWpm} WPM`;
        if (this.captionStatsEl) this.captionStatsEl.textContent = statText;
        if (this.pipRefs?.stats) this.pipRefs.stats.textContent = statText;
        this.hooks.onLiveMetrics?.({ liveWpm, liveWords });
        this.hooks.onLiveCleanup?.(live, text);
      },
      onFallbackNotice: (msg) => {
        if (this.captionStatsEl) this.captionStatsEl.textContent = 'Demo Voice';
        this.hooks.onToast?.(msg);
      },
      onSimulationComplete: () => {
        if (this.state === 'recording') {
          setTimeout(() => {
            if (this.state === 'recording') this.stopAndProcess();
          }, 420);
        }
      },
      onAutoStop: () => {
        this.hooks.onToast?.('5-minute dictation limit reached — submitting');
        this.stopAndProcess();
      }
    });
  }

  cancelRecording() {
    clearTimeout(this.morphHideTimer);
    this.haptic(8);
    this.voice.cancel();
    this.captionEl.classList.remove('visible');
    this.setBubbleVisualState('idle');
    this.applyAnchoredPosition();
    this.hooks.onToast?.('Dictation cancelled');
  }

  cancelProcessing() {
    clearTimeout(this.processingTimer);
    clearTimeout(this.morphHideTimer);
    this.haptic(8);
    this.captionEl.classList.remove('visible');
    this.setBubbleVisualState('idle');
    this.applyAnchoredPosition();
    this.hooks.onToast?.('Processing cancelled');
  }

  async stopAndProcess() {
    if (this.state !== 'recording') return;
    this.haptic(14);
    const { rawText, durationSec } = this.voice.stop();

    if (!rawText) {
      this.captionEl.classList.remove('visible');
      this.setBubbleVisualState('idle');
      this.applyAnchoredPosition();
      this.syncPipState('idle');
      this.hooks.onToast?.('No speech detected — tap Demo Voice to preview', {
        actionLabel: 'Demo Voice',
        onAction: () => this.startRecording({ forceSimulated: true })
      });
      return;
    }

    this.setBubbleVisualState('processing');
    this.captionTextEl.classList.add('is-morphing-out');
    this.syncPipState('processing');

    const s = store.getState();
    const activePill = CONTEXT_PILLS.find((p) => p.id === s.activeContextPill) || CONTEXT_PILLS[0];
    const usePillContext = this.activeContext.appId === 'voxflow';

    const result = await polishWithOptionalGemini(rawText, {
      styles: s.styles,
      dictionary: s.dictionary,
      snippets: s.snippets,
      category: usePillContext ? activePill.category : this.activeContext.category,
      toneOverride: usePillContext ? activePill.tone : undefined,
      durationSec,
      ai: s.ai
    });

    // Smoothly morph the dark live-diff card into the final polished sentence
    this.processingTimer = setTimeout(() => {
      this.captionEl.dataset.phase = 'morphed';
      const badgeHtml = `${icon('check')}<span>${result.engine === 'gemini' ? 'GEMINI POLISHED' : 'POLISHED'}</span>`;
      if (this.captionBadgeEl) this.captionBadgeEl.innerHTML = badgeHtml;
      if (this.captionStatsEl) this.captionStatsEl.textContent = `${result.wpm} WPM`;
      this.captionTextEl.classList.remove('is-morphing-out');
      this.captionTextEl.innerHTML = `<span class="morphed-final-sentence">${escHtml(result.polished)}</span>`;

      if (this.pipRefs) {
        this.pipRefs.badge.innerHTML = badgeHtml;
        this.pipRefs.stats.textContent = 'Copied';
        this.pipRefs.diffBody.innerHTML = `<span class="morphed-final-sentence">${escHtml(result.polished)}</span>`;
      }

      this.commitDictationResult(result);

      this.morphHideTimer = setTimeout(() => {
        this.captionEl.classList.remove('visible');
        this.setBubbleVisualState('idle');
        this.applyAnchoredPosition();
        this.syncPipState('idle');
      }, 820);
    }, 180);
  }

  async commitDictationResult(result) {
    if (!result.polished) return;

    const s = store.getState();
    const recordId = `t_${Date.now()}`;
    const isFloatingMode = Boolean(this.pipWindow || this.isMiniCapsule || this.nativeOverlayActive);

    // Check Free tier soft limit notice
    if (s.user.plan === 'free' && s.user.weeklyWordsUsed + result.wordCount > s.user.weeklyWordLimit) {
      this.hooks.onToast?.('Weekly 2,000-word Free limit reached — switch to Pro in Settings');
    }

    store.update((st) => {
      if (!st.privacy.zeroDataRetention) {
        st.transcripts.unshift({
          id: recordId,
          appId: this.activeContext.appId,
          appName: isFloatingMode ? 'Float Pill' : this.activeContext.appName,
          appColor: this.activeContext.appColor,
          category: this.activeContext.category,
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

      for (const trig of result.triggeredSnippets) {
        const found = st.snippets.find((sn) => sn.id === trig.id);
        if (found) found.uses = (found.uses || 0) + 1;
      }

      st.user.totalWords += result.wordCount;
      st.user.weeklyWordsUsed += result.wordCount;
      st.user.avgWpm = Math.round((st.user.avgWpm * 4 + result.wpm) / 5);
      st.user.lastSyncedAt = Date.now();
    }, 'dictation-committed');

    this.clearFocusedInputIfDetached();

    if (isFloatingMode) {
      const injected = await this.nativeBridge.injectText(result.polished, {
        autoCopy: s.bubble.autoCopy !== false
      });
      this.hooks.onToast?.(
        injected.method === 'accessibility'
          ? `Injected into active app (${result.wpm} WPM)`
          : `Auto-copied to clipboard (${result.wpm} WPM)`,
        { iconName: injected.method === 'accessibility' ? 'check' : 'copy' }
      );
    } else if (this.activeTargetEl) {
      const target = this.activeTargetEl;
      const previousValue = target.value ?? '';
      const prefix = previousValue && !previousValue.endsWith(' ') && !previousValue.endsWith('\n')
        ? `${previousValue} `
        : previousValue;
      const nextValue = `${prefix}${result.polished}`;
      target.value = nextValue;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.focus();

      if (s.bubble.autoCopy !== false) {
        this.nativeBridge.copyToClipboard(result.polished).catch(() => {});
      }

      this.pendingUndo = { target, previousValue, recordId };
      this.hooks.onToast?.(
        s.bubble.autoCopy !== false
          ? `Inserted & auto-copied (${result.wpm} WPM)`
          : `Inserted into ${this.activeContext.appName}`,
        {
          iconName: 'check',
          actionLabel: 'Undo',
          onAction: () => this.undoLastInsertion()
        }
      );
    } else {
      const injected = await this.nativeBridge.injectText(result.polished, {
        autoCopy: s.bubble.autoCopy !== false
      });
      this.hooks.onToast?.(
        injected.method === 'accessibility'
          ? `Injected into active app (${result.wpm} WPM)`
          : injected.copied
            ? `Polished & auto-copied (${result.wpm} WPM)`
            : `Polished (${result.wpm} WPM)`,
        { iconName: injected.method === 'accessibility' ? 'check' : injected.copied ? 'copy' : 'check' }
      );
    }

    this.hooks.onDictationComplete?.(result);
  }

  syncFloatButtonsUI() {
    const active = Boolean(this.nativeOverlayActive || this.pipWindow || this.isMiniCapsule);
    const homeBtn = document.getElementById('homeFloatPillBtn');
    const topBtn = document.getElementById('topbarFloatBtn');
    if (homeBtn) {
      homeBtn.classList.toggle('active', active);
      const span = homeBtn.querySelector('span');
      if (span) span.textContent = this.nativeOverlayActive ? 'Overlay Active' : 'Float Pill';
    }
    if (topBtn) {
      topBtn.classList.toggle('active', active);
    }
  }

  async toggleFloatPill() {
    if (this.pipWindow || this.isMiniCapsule || this.nativeOverlayActive) {
      await this.exitFloatMode();
      return;
    }

    const caps = this.nativeBridge.getCapabilities();
    if (caps.hasOverlayPlugin) {
      const s = store.getState();
      const res = await this.nativeBridge.toggleFloatingOverlay(true, {
        size: s.bubble?.size ?? 0.85,
        whisperMode: Boolean(s.bubble?.whisperMode),
        lang: s.languages?.[0] || 'en-US',
        theme: document.documentElement?.dataset?.theme || s.theme || 'light'
      });
      if (res?.handledNatively) {
        this.nativeOverlayActive = Boolean(res.active);
        this.syncFloatButtonsUI();
        if (res.permissionRequired) {
          this.hooks.onToast?.('Grant Display Over Other Apps permission in Android Settings', {
            iconName: 'alertTriangle',
            actionLabel: 'Repair',
            onAction: () => this.hooks.onOpenRepair?.()
          });
        } else {
          this.hooks.onToast?.(
            this.nativeOverlayActive ? 'Android Floating Overlay active across all apps' : 'Android Floating Overlay paused',
            { iconName: 'pip' }
          );
        }
        return;
      }
    }

    if ('documentPictureInPicture' in window) {
      try {
        const pipWin = await window.documentPictureInPicture.requestWindow({
          width: 356,
          height: 228
        });
        this.mountDocumentPiP(pipWin);
        this.syncFloatButtonsUI();
        return;
      } catch {
        // Fall through cleanly to Mini-Capsule fallback
      }
    }

    this.isMiniCapsule = true;
    document.body.classList.add('mini-capsule-mode');
    this.syncFromStore();
    this.syncFloatButtonsUI();
    this.hooks.onToast?.('Mini-Capsule active — tap pill to speak & auto-copy');
  }

  async exitFloatMode() {
    if (this.nativeOverlayActive) {
      await this.nativeBridge.toggleFloatingOverlay(false);
      this.nativeOverlayActive = false;
      this.hooks.onToast?.('Android Floating Overlay paused', { iconName: 'pip' });
    }
    if (this.pipWindow) {
      try {
        this.pipWindow.close();
      } catch {
        // ignore
      }
      this.pipWindow = null;
      this.pipRefs = null;
    }
    if (this.isMiniCapsule) {
      this.isMiniCapsule = false;
      document.body.classList.remove('mini-capsule-mode');
      this.applyAnchoredPosition();
    }
    this.syncFloatButtonsUI();
  }

  mountDocumentPiP(pipWin) {
    this.pipWindow = pipWin;
    const doc = pipWin.document;
    const isDark = document.documentElement.dataset.theme === 'dark';
    doc.documentElement.dataset.theme = isDark ? 'dark' : 'light';

    // Copy stylesheets into PiP window
    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
      const clone = doc.createElement('link');
      clone.rel = 'stylesheet';
      clone.href = link.href;
      doc.head.appendChild(clone);
    });

    doc.body.style.cssText = `
      margin: 0; padding: 14px; min-height: 100vh; display: flex; flex-direction: column;
      justify-content: space-between; gap: 12px; background: var(--bg-canvas); color: var(--ink-primary);
      font-family: var(--font-sans); box-sizing: border-box;
    `;

    doc.body.innerHTML = `
      <div style="border-radius:16px; background:rgba(14,14,18,0.94); color:#F5F4F0; padding:11px 13px; border:1px solid rgba(255,255,255,0.12); flex:1; display:flex; flex-direction:column; gap:6px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
          <span class="cleaning-badge" id="pipBadge">${icon('wand')}<span>CLEANING IT UP</span></span>
          <span class="caption-cleanup-stats" id="pipStats">Float PiP • Auto-copy</span>
        </div>
        <div id="pipDiffBody" style="font-size:13px; line-height:1.45; overflow-y:auto;">Tap capsule below to speak. Tapping Confirm auto-copies to clipboard.</div>
      </div>

      <div style="display:flex; align-items:center; justify-content:center; gap:10px;">
        <button class="bubble-ctrl-btn bubble-ctrl-cancel" id="pipCancelBtn" aria-label="Cancel">${icon('close')}</button>
        <button class="bubble-live-center" id="pipToggleBtn" style="cursor:pointer; border:none;">
          <div class="bubble-waveform" id="pipWaveform">
            <span class="wf-bar"></span><span class="wf-bar"></span><span class="wf-bar"></span>
            <span class="wf-bar"></span><span class="wf-bar"></span><span class="wf-bar"></span><span class="wf-bar"></span>
          </div>
          <span class="bubble-timer" id="pipTimer">0:00</span>
        </button>
        <button class="bubble-ctrl-btn bubble-ctrl-done" id="pipDoneBtn" aria-label="Confirm and copy">${icon('check')}</button>
      </div>
    `;

    this.pipRefs = {
      badge: doc.getElementById('pipBadge'),
      stats: doc.getElementById('pipStats'),
      diffBody: doc.getElementById('pipDiffBody'),
      bars: Array.from(doc.querySelectorAll('#pipWaveform .wf-bar')),
      timer: doc.getElementById('pipTimer')
    };

    doc.getElementById('pipCancelBtn').addEventListener('click', () => this.cancelRecording());
    doc.getElementById('pipDoneBtn').addEventListener('click', () => this.stopAndProcess());
    doc.getElementById('pipToggleBtn').addEventListener('click', () => {
      if (this.state === 'idle') {
        this.pipRefs.badge.innerHTML = `${icon('wand')}<span>CLEANING IT UP</span>`;
        this.pipRefs.diffBody.textContent = 'Listening…';
        this.startRecording();
      } else if (this.state === 'recording') {
        this.stopAndProcess();
      }
    });

    pipWin.addEventListener('pagehide', () => {
      this.pipWindow = null;
      this.pipRefs = null;
    });
  }

  syncPipState(nextState) {
    if (!this.pipRefs) return;
    if (nextState === 'idle') {
      this.pipRefs.timer.textContent = '0:00';
      this.pipRefs.bars.forEach((b) => { b.style.height = '6px'; });
    }
  }

  undoLastInsertion() {
    if (!this.pendingUndo) return;
    const { target, previousValue, recordId } = this.pendingUndo;
    if (target && document.body.contains(target)) {
      target.value = previousValue;
      target.dispatchEvent(new Event('input', { bubbles: true }));
    }
    store.update((st) => {
      st.transcripts = st.transcripts.filter((t) => t.id !== recordId);
    }, 'dictation-undone');
    this.pendingUndo = null;
    this.haptic(10);
    this.hooks.onToast?.('Insertion undone');
  }
}
