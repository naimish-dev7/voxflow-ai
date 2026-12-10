/* ==========================================================================
   VoxFlow Native Bridge (Capacitor Android APK + Progressive Web Fallback)
   - Detects Capacitor plugins & Android @JavascriptInterface cleanly
   - Routes Float Pill toggle to native Android System Alert Window overlay
     when available, or signals web-fallback (Document PiP / Mini-Capsule)
   - Auto-injects confirmed dictation via Android AccessibilityService with
     focused DOM input and clipboard fallbacks
   - Subscribes to native overlay lifecycle and permission events
   ========================================================================== */

const OVERLAY_CANDIDATES = [
  'overlayPlugin',
  'floatingBubblePlugin',
  'bridgePlugin',
  'androidInterface'
];

const ACCESSIBILITY_CANDIDATES = [
  'accessibilityPlugin',
  'bridgePlugin',
  'overlayPlugin',
  'androidInterface'
];

const OVERLAY_EVENT_MAP = [
  { domEvent: 'voxflow:overlay-start', capEvent: 'overlayStart', kind: 'start' },
  { domEvent: 'voxflow:overlay-stop', capEvent: 'overlayStop', kind: 'stop' },
  { domEvent: 'voxflow:overlay-transcript', capEvent: 'overlayTranscript', kind: 'transcript' },
  { domEvent: 'voxflow:permission-change', capEvent: 'permissionChange', kind: 'permission' }
];

function parseJsonIfNeeded(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function parseBoolField(raw, keys) {
  const val = parseJsonIfNeeded(raw);
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.toLowerCase();
    if (low === 'true') return true;
    if (low === 'false') return false;
  }
  if (val && typeof val === 'object') {
    for (const key of keys) {
      if (key in val) return Boolean(val[key]);
    }
  }
  return null;
}

export class VoxFlowNativeBridge {
  constructor() {
    this.overlayActive = false;
    this.lastInjectionMethod = 'none';
    this.lastConfig = {};
    this.permissions = {
      overlay: null,
      accessibility: null
    };
  }

  _getWindow() {
    return typeof window !== 'undefined' ? window : null;
  }

  _getPluginHandles() {
    const win = this._getWindow();
    const capacitor = win?.Capacitor || null;
    const capPlugins = capacitor?.Plugins || {};

    return {
      win,
      capacitor,
      overlayPlugin: capPlugins.VoxFlowOverlay || win?.VoxFlowOverlay || null,
      bridgePlugin: capPlugins.VoxFlowBridge || win?.VoxFlowBridge || null,
      accessibilityPlugin: capPlugins.VoxFlowAccessibility || win?.VoxFlowAccessibility || null,
      floatingBubblePlugin: capPlugins.FloatingBubble || win?.FloatingBubble || null,
      androidInterface: win?.VoxFlowAndroid || null,
      clipboardPlugin: capPlugins.Clipboard || null
    };
  }

  _getOrderedCandidates(preferredOrder) {
    const handles = this._getPluginHandles();
    const list = [];
    const seen = new Set();

    for (const key of preferredOrder) {
      const instance = handles[key];
      if (instance && !seen.has(instance)) {
        seen.add(instance);
        list.push({
          key,
          instance,
          isAndroidInterface: key === 'androidInterface'
        });
      }
    }
    return list;
  }

  _findMethod(candidates, methodNames) {
    for (const candidate of candidates) {
      for (const methodName of methodNames) {
        const fn = candidate.instance?.[methodName];
        if (typeof fn === 'function') {
          return { candidate, methodName, fn };
        }
      }
    }
    return null;
  }

  async _invokeMethod(hit, capPayload, androidArgs = []) {
    if (!hit) return { called: false, result: undefined };
    const { candidate, fn } = hit;
    const raw = candidate.isAndroidInterface
      ? fn.apply(candidate.instance, androidArgs)
      : capPayload === undefined
        ? fn.call(candidate.instance)
        : fn.call(candidate.instance, capPayload);
    const resolved = raw && typeof raw.then === 'function' ? await raw : raw;
    return { called: true, result: parseJsonIfNeeded(resolved) };
  }

  async _checkPermission(candidateKeys, methodNames, cacheField, boolKeys, errMsg) {
    const hit = this._findMethod(this._getOrderedCandidates(candidateKeys), methodNames);
    if (!hit) {
      return { granted: false, native: false, status: 'web-fallback' };
    }

    try {
      const { result } = await this._invokeMethod(hit, undefined, []);
      const granted = Boolean(parseBoolField(result, boolKeys));
      this.permissions[cacheField] = granted;
      return { granted, native: true, status: granted ? 'granted' : 'denied' };
    } catch (err) {
      return {
        granted: false,
        native: true,
        status: 'error',
        error: err?.message || errMsg
      };
    }
  }

  async _requestPermission(candidateKeys, methodNames, cacheField, boolKeys, actionKey, errMsg) {
    const hit = this._findMethod(this._getOrderedCandidates(candidateKeys), methodNames);
    if (!hit) {
      return { [actionKey]: false, granted: false, native: false, mode: 'web-fallback' };
    }

    try {
      const { result } = await this._invokeMethod(hit, undefined, []);
      const parsed = parseBoolField(result, boolKeys);
      if (parsed !== null) {
        this.permissions[cacheField] = parsed;
      }
      return { [actionKey]: true, granted: Boolean(parsed), native: true };
    } catch (err) {
      return {
        [actionKey]: false,
        granted: false,
        native: true,
        error: err?.message || errMsg
      };
    }
  }

  getCapabilities() {
    const {
      win,
      capacitor,
      overlayPlugin,
      bridgePlugin,
      accessibilityPlugin,
      floatingBubblePlugin,
      androidInterface
    } = this._getPluginHandles();

    const isCapacitor = Boolean(
      capacitor && (
        (typeof capacitor.isNativePlatform === 'function' && capacitor.isNativePlatform()) ||
        capacitor.isNative === true
      )
    );

    const platform = typeof capacitor?.getPlatform === 'function'
      ? capacitor.getPlatform()
      : androidInterface
        ? 'android'
        : 'web';

    const hasOverlayMethods = Boolean(this._findMethod(
      this._getOrderedCandidates(OVERLAY_CANDIDATES),
      ['startOverlay', 'stopOverlay', 'toggleOverlay', 'setOverlayEnabled']
    ));
    const hasAccessibilityMethods = Boolean(this._findMethod(
      this._getOrderedCandidates(ACCESSIBILITY_CANDIDATES),
      ['injectText', 'commitTextToFocusedNode', 'insertText']
    ));

    const hasOverlayPlugin = Boolean(overlayPlugin || floatingBubblePlugin || hasOverlayMethods);
    const hasAccessibilityPlugin = Boolean(accessibilityPlugin || hasAccessibilityMethods);
    const hasAnyPlugin = Boolean(
      overlayPlugin || bridgePlugin || accessibilityPlugin || floatingBubblePlugin || androidInterface
    );

    const nav = typeof navigator !== 'undefined' ? navigator : null;

    return {
      isNative: isCapacitor || hasAnyPlugin,
      isCapacitor,
      platform,
      hasAndroidInterface: Boolean(androidInterface),
      hasOverlayPlugin,
      hasAccessibilityPlugin,
      hasBridgePlugin: Boolean(bridgePlugin),
      plugins: {
        VoxFlowOverlay: Boolean(overlayPlugin),
        VoxFlowBridge: Boolean(bridgePlugin),
        VoxFlowAccessibility: Boolean(accessibilityPlugin),
        FloatingBubble: Boolean(floatingBubblePlugin),
        VoxFlowAndroid: Boolean(androidInterface)
      },
      webFallbacks: {
        documentPiP: Boolean(win && 'documentPictureInPicture' in win),
        clipboard: Boolean(nav?.clipboard?.writeText),
        speechRecognition: Boolean(win && (win.SpeechRecognition || win.webkitSpeechRecognition))
      }
    };
  }

  isNative() {
    return this.getCapabilities().isNative;
  }

  getStatusSummary() {
    const capabilities = this.getCapabilities();
    return {
      mode: capabilities.hasOverlayPlugin ? 'android-overlay' : 'web-fallback',
      isNative: capabilities.isNative,
      platform: capabilities.platform,
      overlayActive: this.overlayActive,
      overlayPermission: this.permissions.overlay,
      accessibilityPermission: this.permissions.accessibility,
      lastInjectionMethod: this.lastInjectionMethod,
      capabilities
    };
  }

  checkOverlayPermission() {
    return this._checkPermission(
      OVERLAY_CANDIDATES,
      ['checkOverlayPermission', 'hasOverlayPermission', 'canDrawOverlays'],
      'overlay',
      ['granted', 'allowed', 'enabled', 'canDrawOverlays', 'ok'],
      'Failed to check overlay permission'
    );
  }

  requestOverlayPermission() {
    return this._requestPermission(
      OVERLAY_CANDIDATES,
      ['requestOverlayPermission', 'openOverlaySettings', 'ensureOverlayPermission'],
      'overlay',
      ['granted', 'allowed', 'enabled', 'ok'],
      'requested',
      'Failed to request overlay permission'
    );
  }

  checkAccessibilityPermission() {
    return this._checkPermission(
      ACCESSIBILITY_CANDIDATES,
      ['checkAccessibilityPermission', 'isAccessibilityEnabled', 'isAccessibilityServiceEnabled', 'hasAccessibilityPermission'],
      'accessibility',
      ['granted', 'enabled', 'allowed', 'active', 'ok'],
      'Failed to check accessibility permission'
    );
  }

  requestAccessibilitySettings() {
    return this._requestPermission(
      ACCESSIBILITY_CANDIDATES,
      ['requestAccessibilitySettings', 'openAccessibilitySettings', 'requestAccessibilityPermission'],
      'accessibility',
      ['granted', 'enabled', 'opened', 'ok'],
      'opened',
      'Failed to open accessibility settings'
    );
  }

  checkMicrophonePermission() {
    return this._checkPermission(
      OVERLAY_CANDIDATES,
      ['checkMicrophonePermission', 'hasMicrophonePermission'],
      'microphone',
      ['granted', 'allowed', 'ok'],
      'Failed to check microphone permission'
    );
  }

  requestMicrophonePermission() {
    return this._requestPermission(
      OVERLAY_CANDIDATES,
      ['requestMicrophonePermission'],
      'microphone',
      ['granted', 'allowed', 'requested', 'ok'],
      'requested',
      'Failed to request microphone permission'
    );
  }

  checkBatteryOptimization() {
    return this._checkPermission(
      OVERLAY_CANDIDATES,
      ['checkBatteryOptimization', 'isBatteryOptimizationIgnored'],
      'batteryUnrestricted',
      ['granted', 'ignored', 'unrestricted', 'ok'],
      'Failed to check battery optimization'
    );
  }

  requestBatteryOptimization() {
    return this._requestPermission(
      OVERLAY_CANDIDATES,
      ['requestBatteryOptimization', 'requestIgnoreBatteryOptimizations'],
      'batteryUnrestricted',
      ['granted', 'ignored', 'opened', 'ok'],
      'opened',
      'Failed to open battery optimization settings'
    );
  }

  async isOverlayActive() {
    const hit = this._findMethod(
      this._getOrderedCandidates(OVERLAY_CANDIDATES),
      ['isOverlayActive', 'isOverlayRunning']
    );
    if (!hit) return this.overlayActive;
    try {
      const { result } = await this._invokeMethod(hit, undefined, []);
      const parsed = parseBoolField(result, ['active', 'running', 'enabled', 'ok']);
      if (parsed !== null) this.overlayActive = parsed;
      return this.overlayActive;
    } catch {
      return this.overlayActive;
    }
  }

  hasNativeSpeech() {
    const { androidInterface } = this._getPluginHandles();
    return Boolean(
      androidInterface &&
      typeof androidInterface.startSpeechCapture === 'function' &&
      typeof androidInterface.stopSpeechCapture === 'function'
    );
  }

  startSpeechCapture(options = {}, handlers = {}) {
    const win = this._getWindow();
    const { androidInterface } = this._getPluginHandles();
    if (!win || !androidInterface || typeof androidInterface.startSpeechCapture !== 'function') {
      return null;
    }

    const disposers = [];
    const bind = (eventName, fn) => {
      if (typeof fn !== 'function') return;
      const listener = (evt) => {
        const detail = parseJsonIfNeeded(evt?.detail !== undefined ? evt.detail : evt);
        fn(detail || {});
      };
      win.addEventListener(eventName, listener);
      disposers.push(() => win.removeEventListener(eventName, listener));
    };

    bind('voxflow:speech-partial', handlers.onPartial);
    bind('voxflow:speech-final', handlers.onFinal);
    bind('voxflow:speech-rms', handlers.onRms);
    bind('voxflow:speech-error', handlers.onError);
    bind('voxflow:speech-end', handlers.onEnd);

    try {
      const raw = androidInterface.startSpeechCapture(JSON.stringify({
        lang: options.lang || 'en-US',
        whisperMode: Boolean(options.whisperMode)
      }));
      const parsed = parseJsonIfNeeded(raw);
      if (parsed && parsed.ok === false) {
        for (const d of disposers) d();
        return null;
      }
    } catch {
      for (const d of disposers) d();
      return null;
    }

    return () => {
      for (const d of disposers) {
        try { d(); } catch {}
      }
      this.stopSpeechCapture();
    };
  }

  stopSpeechCapture() {
    const { androidInterface } = this._getPluginHandles();
    if (androidInterface && typeof androidInterface.stopSpeechCapture === 'function') {
      try {
        androidInterface.stopSpeechCapture();
      } catch {
        // Ignore stop errors
      }
    }
  }

  async toggleFloatingOverlay(enabled, options = {}) {
    const targetEnabled = typeof enabled === 'boolean' ? enabled : !this.overlayActive;
    const payload = {
      enabled: targetEnabled,
      size: options.size ?? 0.85,
      whisperMode: Boolean(options.whisperMode),
      lang: options.lang || 'en-US',
      theme: options.theme || 'light'
    };

    const preferredMethods = targetEnabled
      ? ['startOverlay', 'toggleOverlay', 'setOverlayEnabled']
      : ['stopOverlay', 'toggleOverlay', 'setOverlayEnabled'];

    const hit = this._findMethod(this._getOrderedCandidates(OVERLAY_CANDIDATES), preferredMethods);
    if (!hit) {
      this.overlayActive = false;
      return { handledNatively: false, active: false, mode: 'web-fallback' };
    }

    if (targetEnabled) {
      const perm = await this.checkOverlayPermission();
      if (perm.native && !perm.granted) {
        if (options.autoRequestPermission !== false) {
          await this.requestOverlayPermission();
        }
        this.overlayActive = false;
        return {
          handledNatively: true,
          active: false,
          mode: 'android-overlay',
          permissionRequired: true
        };
      }
    }

    try {
      const androidArgs = (hit.methodName === 'setOverlayEnabled' || hit.methodName === 'toggleOverlay')
        ? [targetEnabled]
        : [JSON.stringify(payload)];
      const { result } = await this._invokeMethod(hit, payload, androidArgs);
      const parsedActive = parseBoolField(result, ['active', 'enabled', 'running', 'ok']);
      const active = parsedActive !== null ? parsedActive : targetEnabled;

      this.overlayActive = Boolean(active);
      return {
        handledNatively: true,
        active: this.overlayActive,
        mode: 'android-overlay'
      };
    } catch (err) {
      this.overlayActive = false;
      return {
        handledNatively: false,
        active: false,
        mode: 'web-fallback',
        error: err?.message || 'Native overlay invocation failed'
      };
    }
  }

  async syncBubbleConfig(config = {}) {
    this.lastConfig = { ...this.lastConfig, ...config };
    const hit = this._findMethod(
      this._getOrderedCandidates(OVERLAY_CANDIDATES),
      ['syncBubbleConfig', 'updateOverlayConfig', 'configureOverlay', 'setOverlayConfig']
    );

    if (!hit) {
      return { synced: false, native: false, config: this.lastConfig };
    }

    try {
      await this._invokeMethod(hit, this.lastConfig, [JSON.stringify(this.lastConfig)]);
      return { synced: true, native: true, config: this.lastConfig };
    } catch (err) {
      return {
        synced: false,
        native: true,
        config: this.lastConfig,
        error: err?.message || 'Failed to sync native bubble config'
      };
    }
  }

  async copyToClipboard(text) {
    const str = String(text ?? '');
    if (!str) return false;

    const { clipboardPlugin, androidInterface } = this._getPluginHandles();
    if (androidInterface && typeof androidInterface.copyToClipboard === 'function') {
      try {
        const res = parseJsonIfNeeded(androidInterface.copyToClipboard(str));
        if (res === true || res?.ok === true) return true;
      } catch {
        // Fall through to Capacitor / Web Clipboard fallback
      }
    }
    if (clipboardPlugin && typeof clipboardPlugin.write === 'function') {
      try {
        await clipboardPlugin.write({ string: str });
        return true;
      } catch {
        // Fall through to Web Clipboard API / execCommand fallback
      }
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(str);
        return true;
      } catch {
        // Fall through to temporary textarea fallback
      }
    }

    if (typeof document === 'undefined' || !document.body) return false;

    const previousFocus = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.value = str;
    textarea.setAttribute('readonly', '');
    textarea.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none;';
    document.body.appendChild(textarea);

    let copied = false;
    try {
      textarea.focus({ preventScroll: true });
      textarea.select();
      textarea.setSelectionRange(0, str.length);
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      textarea.remove();
      if (previousFocus && previousFocus !== textarea && typeof previousFocus.focus === 'function') {
        try {
          previousFocus.focus({ preventScroll: true });
        } catch {
          // Ignore focus restore failures
        }
      }
    }

    return Boolean(copied);
  }

  _injectIntoDomElement(targetEl, text, options = {}) {
    if (!targetEl || typeof document === 'undefined' || !document.body?.contains(targetEl)) {
      return false;
    }
    if (targetEl.disabled || targetEl.readOnly) {
      return false;
    }

    const isInput = targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA';
    const prop = isInput ? 'value' : targetEl.isContentEditable ? 'textContent' : null;
    if (!prop) return false;

    const prev = targetEl[prop] ?? '';
    const needsSpace =
      !options.replace &&
      prev.length > 0 &&
      !prev.endsWith(' ') &&
      !prev.endsWith('\n') &&
      options.prependSpace !== false;

    targetEl[prop] = options.replace ? text : `${prev}${needsSpace ? ' ' : ''}${text}`;
    targetEl.dispatchEvent(new Event('input', { bubbles: true }));
    targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    targetEl.focus?.({ preventScroll: true });
    return true;
  }

  async injectText(text, options = {}) {
    const value = String(text ?? '');
    if (!value.trim()) {
      return { ok: false, method: 'none', copied: false, error: 'Empty text' };
    }

    const autoCopy = options.autoCopy !== false;
    let nativeError;

    // 1. Try native Android AccessibilityService injection
    const hit = this._findMethod(
      this._getOrderedCandidates(ACCESSIBILITY_CANDIDATES),
      ['injectText', 'commitTextToFocusedNode', 'insertText']
    );

    if (hit) {
      try {
        const capPayload = {
          text: value,
          replaceSelection: Boolean(options.replace),
          packageName: options.packageName || ''
        };
        const { result } = await this._invokeMethod(hit, capPayload, [value]);
        const explicitStatus = parseBoolField(result, ['ok', 'success', 'injected', 'inserted']);
        if (explicitStatus !== false) {
          const method = result?.method === 'clipboard' ? 'clipboard' : 'accessibility';
          const copied = method === 'clipboard'
            ? true
            : (autoCopy ? await this.copyToClipboard(value) : false);
          this.lastInjectionMethod = method;
          return { ok: true, method, copied };
        }
        nativeError = typeof result?.error === 'string'
          ? result.error
          : 'Native accessibility target unavailable';
      } catch (err) {
        nativeError = err?.message || 'Native accessibility injection failed';
      }
    }

    // 2. Try focused DOM element fallback + guaranteed clipboard fallback
    const domInjected = this._injectIntoDomElement(options.targetEl, value, options);
    const copied = await this.copyToClipboard(value);

    if (domInjected) {
      this.lastInjectionMethod = 'dom-input';
      return {
        ok: true,
        method: 'dom-input',
        copied,
        ...(nativeError ? { error: nativeError } : {})
      };
    }

    if (copied) {
      this.lastInjectionMethod = 'clipboard';
      return {
        ok: true,
        method: 'clipboard',
        copied: true,
        ...(nativeError ? { error: nativeError } : {})
      };
    }

    this.lastInjectionMethod = 'none';
    return {
      ok: false,
      method: 'none',
      copied: false,
      error: nativeError || 'No active input field or clipboard access'
    };
  }

  subscribeNativeEvents(handlers = {}) {
    const win = this._getWindow();
    const disposers = [];

    const dispatch = (kind, rawPayload) => {
      const payload = parseJsonIfNeeded(rawPayload?.detail !== undefined ? rawPayload.detail : rawPayload) || {};

      if (kind === 'start') {
        this.overlayActive = true;
        (handlers.onOverlayStart || handlers.onOverlayDictateStart)?.(payload);
      } else if (kind === 'stop') {
        (handlers.onOverlayStop || handlers.onOverlayDictateStop)?.(payload);
      } else if (kind === 'transcript') {
        (handlers.onOverlayTranscript || handlers.onTranscript)?.(payload);
      } else if (kind === 'permission') {
        if (typeof payload.overlay === 'boolean') this.permissions.overlay = payload.overlay;
        if (typeof payload.accessibility === 'boolean') this.permissions.accessibility = payload.accessibility;
        handlers.onPermissionChange?.(payload);
      }
    };

    if (win) {
      for (const spec of OVERLAY_EVENT_MAP) {
        const listener = (evt) => dispatch(spec.kind, evt);
        win.addEventListener(spec.domEvent, listener);
        disposers.push(() => win.removeEventListener(spec.domEvent, listener));
      }
    }

    const pluginCandidates = this._getOrderedCandidates([
      'overlayPlugin',
      'bridgePlugin',
      'accessibilityPlugin',
      'floatingBubblePlugin'
    ]);

    for (const candidate of pluginCandidates) {
      if (typeof candidate.instance?.addListener !== 'function') continue;
      for (const spec of OVERLAY_EVENT_MAP) {
        try {
          const handleOrPromise = candidate.instance.addListener(spec.capEvent, (data) => {
            dispatch(spec.kind, data);
          });
          disposers.push(() => {
            if (!handleOrPromise) return;
            if (typeof handleOrPromise.remove === 'function') {
              handleOrPromise.remove();
            } else if (typeof handleOrPromise.then === 'function') {
              handleOrPromise.then((h) => h?.remove?.()).catch(() => {});
            }
          });
        } catch {
          // Ignore unsupported plugin event names
        }
      }
    }

    return () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }

  emitNativeEvent(eventName, detail = {}) {
    const win = this._getWindow();
    if (!win || typeof CustomEvent === 'undefined') return false;
    return win.dispatchEvent(new CustomEvent(eventName, { detail }));
  }
}

export const nativeBridge = new VoxFlowNativeBridge();

if (typeof window !== 'undefined') {
  window.VoxFlowNative = nativeBridge;
}
