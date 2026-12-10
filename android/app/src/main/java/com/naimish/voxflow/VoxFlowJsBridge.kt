package com.naimish.voxflow

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.lang.ref.WeakReference

object VoxFlowBridgeEvents {
    private var webViewRef: WeakReference<WebView>? = null
    private var pluginRef: WeakReference<VoxFlowBridgePlugin>? = null
    @Volatile
    private var webReady: Boolean = false

    fun attachWebView(webView: WebView?) {
        webViewRef = if (webView != null) WeakReference(webView) else null
    }

    fun attachPlugin(plugin: VoxFlowBridgePlugin?) {
        pluginRef = if (plugin != null) WeakReference(plugin) else null
    }

    fun setWebReady(ready: Boolean) {
        webReady = ready
    }

    fun isWebReady(): Boolean = webReady && (pluginRef?.get() != null || webViewRef?.get() != null)

    fun markWebReadyAndFlush(context: Context) {
        if (!webReady) {
            webReady = true
            flushPendingTranscripts(context)
        }
    }

    fun emitBridgeEvent(capEvent: String, domEvent: String, detail: JSONObject) {
        val plugin = pluginRef?.get()
        if (plugin != null) {
            plugin.emitCapacitorEvent(capEvent, detail)
            return
        }
        emitToWebView(domEvent, detail)
    }

    fun emitToWebView(eventName: String, detail: JSONObject) {
        val wv = webViewRef?.get() ?: return
        if (!webReady) return
        val jsonLiteral = detail.toString()
        val js = "window.dispatchEvent(new CustomEvent(${JSONObject.quote(eventName)}, { detail: $jsonLiteral }));"
        wv.post {
            try {
                wv.evaluateJavascript(js, null)
            } catch (_: Exception) {}
        }
    }

    fun notifyPermissionSnapshot(context: Context) {
        val overlayGranted = Settings.canDrawOverlays(context)
        val accGranted = VoxFlowAccessibilityService.isServiceEnabled(context)
        val micGranted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val batIgnored = pm.isIgnoringBatteryOptimizations(context.packageName)

        emitBridgeEvent(
            capEvent = "permissionChange",
            domEvent = "voxflow:permission-change",
            detail = JSONObject().apply {
                put("overlay", overlayGranted)
                put("accessibility", accGranted)
                put("microphone", micGranted)
                put("batteryUnrestricted", batIgnored)
                put("overlayActive", FloatingPillService.isRunning || VoxFlowConfig.isOverlayActive(context))
            }
        )
    }

    fun flushPendingTranscripts(context: Context) {
        if (!isWebReady()) return
        val pending = VoxFlowConfig.drainPendingTranscripts(context)
        for (item in pending) {
            emitBridgeEvent(
                capEvent = "overlayTranscript",
                domEvent = "voxflow:overlay-transcript",
                detail = item.toJson()
            )
        }
    }
}

class VoxFlowJsBridge(
    private val activity: Activity
) {
    private var inAppSpeechHelper: VoxFlowSpeechHelper? = null

    @JavascriptInterface
    fun checkOverlayPermission(): String {
        val granted = Settings.canDrawOverlays(activity)
        return JSONObject().put("granted", granted).toString()
    }

    @JavascriptInterface
    fun hasOverlayPermission(): String = checkOverlayPermission()

    @JavascriptInterface
    fun canDrawOverlays(): String = checkOverlayPermission()

    @JavascriptInterface
    fun requestOverlayPermission(): String {
        val already = Settings.canDrawOverlays(activity)
        if (!already) {
            activity.runOnUiThread {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${activity.packageName}")
                ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                try {
                    activity.startActivity(intent)
                } catch (_: Exception) {
                    activity.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
                }
            }
        }
        return JSONObject().put("granted", already).put("opened", !already).toString()
    }

    @JavascriptInterface
    fun openOverlaySettings(): String = requestOverlayPermission()

    @JavascriptInterface
    fun checkAccessibilityPermission(): String {
        val enabled = VoxFlowAccessibilityService.isServiceEnabled(activity)
        return JSONObject().put("granted", enabled).toString()
    }

    @JavascriptInterface
    fun isAccessibilityEnabled(): String = checkAccessibilityPermission()

    @JavascriptInterface
    fun isAccessibilityServiceEnabled(): String = checkAccessibilityPermission()

    @JavascriptInterface
    fun requestAccessibilitySettings(): String {
        val enabled = VoxFlowAccessibilityService.isServiceEnabled(activity)
        activity.runOnUiThread {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                activity.startActivity(intent)
            } catch (_: Exception) {}
        }
        return JSONObject().put("granted", enabled).put("opened", true).toString()
    }

    @JavascriptInterface
    fun openAccessibilitySettings(): String = requestAccessibilitySettings()

    @JavascriptInterface
    fun checkMicrophonePermission(): String {
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        return JSONObject().put("granted", granted).toString()
    }

    @JavascriptInterface
    fun requestMicrophonePermission(): String {
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted && activity is MainActivity) {
            activity.runOnUiThread { activity.requestAudioPermissionFromBridge() }
        }
        return JSONObject().put("granted", granted).put("requested", !granted).toString()
    }

    @JavascriptInterface
    fun checkBatteryOptimization(): String {
        val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignored = pm.isIgnoringBatteryOptimizations(activity.packageName)
        return JSONObject().put("granted", ignored).toString()
    }

    @JavascriptInterface
    fun requestBatteryOptimization(): String {
        val pm = activity.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignored = pm.isIgnoringBatteryOptimizations(activity.packageName)
        if (!ignored) {
            activity.runOnUiThread {
                val intent = Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:${activity.packageName}")
                )
                try {
                    activity.startActivity(intent)
                } catch (_: Exception) {
                    try {
                        activity.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    } catch (_: Exception) {}
                }
            }
        }
        return JSONObject().put("granted", ignored).put("opened", !ignored).toString()
    }

    @JavascriptInterface
    fun startOverlay(configJson: String?): String {
        if (!Settings.canDrawOverlays(activity)) {
            return JSONObject()
                .put("active", false)
                .put("ok", false)
                .put("permissionRequired", true)
                .toString()
        }
        if (!configJson.isNullOrBlank()) {
            VoxFlowConfig.saveFromJson(activity, configJson)
        }
        activity.runOnUiThread {
            if (activity is MainActivity) {
                activity.ensureNotificationPermissionAndStartOverlay()
            } else {
                FloatingPillService.start(activity)
            }
        }
        return JSONObject().put("active", true).put("ok", true).toString()
    }

    @JavascriptInterface
    fun stopOverlay(configJson: String?): String {
        if (!configJson.isNullOrBlank()) {
            VoxFlowConfig.saveFromJson(activity, configJson)
        }
        activity.runOnUiThread {
            FloatingPillService.stop(activity)
        }
        return JSONObject().put("active", false).put("ok", true).toString()
    }

    @JavascriptInterface
    fun toggleOverlay(enabled: Boolean): String = if (enabled) startOverlay(null) else stopOverlay(null)

    @JavascriptInterface
    fun setOverlayEnabled(enabled: Boolean): String = toggleOverlay(enabled)

    @JavascriptInterface
    fun isOverlayActive(): String {
        val active = FloatingPillService.isRunning || VoxFlowConfig.isOverlayActive(activity)
        return JSONObject().put("active", active).toString()
    }

    @JavascriptInterface
    fun syncBubbleConfig(configJson: String?): String {
        VoxFlowBridgeEvents.markWebReadyAndFlush(activity)
        if (configJson.isNullOrBlank()) {
            return JSONObject().put("synced", false).toString()
        }
        val cfg = VoxFlowConfig.saveFromJson(activity, configJson)
        activity.runOnUiThread {
            if (activity is MainActivity) {
                activity.applySystemBarsTheme(cfg.theme)
            }
            if (FloatingPillService.isRunning) {
                FloatingPillService.refreshConfig(activity)
            }
        }
        return JSONObject().put("synced", true).put("theme", cfg.theme).toString()
    }

    @JavascriptInterface
    fun injectText(text: String?): String {
        val value = text.orEmpty()
        val cfg = VoxFlowConfig.load(activity)
        val result = VoxFlowAccessibilityService.injectText(
            context = activity,
            text = value,
            replaceSelection = false,
            autoCopy = cfg.autoCopy
        )
        return JSONObject().apply {
            put("ok", result.ok)
            put("method", result.method)
            if (result.error != null) put("error", result.error)
        }.toString()
    }

    @JavascriptInterface
    fun copyToClipboard(text: String?): String {
        val ok = VoxFlowAccessibilityService.copyToClipboard(activity, text.orEmpty())
        return JSONObject().put("ok", ok).toString()
    }

    @JavascriptInterface
    fun startSpeechCapture(optionsJson: String?): String {
        val hasMic = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasMic) {
            if (activity is MainActivity) {
                activity.runOnUiThread { activity.requestAudioPermissionFromBridge() }
            }
            return JSONObject().put("ok", false).put("error", "Microphone permission required").toString()
        }

        val opts = try { JSONObject(optionsJson ?: "{}") } catch (_: Exception) { JSONObject() }
        val lang = opts.optString("lang", "en-US")
        val whisper = opts.optBoolean("whisperMode", false)

        activity.runOnUiThread {
            if (inAppSpeechHelper == null) {
                inAppSpeechHelper = VoxFlowSpeechHelper(
                    context = activity.applicationContext,
                    onPartial = { raw ->
                        VoxFlowBridgeEvents.emitToWebView("voxflow:speech-partial", JSONObject().put("text", raw))
                    },
                    onFinalSegment = { raw ->
                        VoxFlowBridgeEvents.emitToWebView("voxflow:speech-final", JSONObject().put("text", raw))
                    },
                    onRmsLevel = { level ->
                        VoxFlowBridgeEvents.emitToWebView("voxflow:speech-rms", JSONObject().put("level", level.toDouble()))
                    },
                    onError = { fatal, message ->
                        VoxFlowBridgeEvents.emitToWebView(
                            "voxflow:speech-error",
                            JSONObject().put("fatal", fatal).put("message", message)
                        )
                    }
                )
            }
            inAppSpeechHelper?.start(lang, whisper)
        }
        return JSONObject().put("ok", true).toString()
    }

    @JavascriptInterface
    fun stopSpeechCapture() {
        activity.runOnUiThread {
            inAppSpeechHelper?.stop()
        }
    }

    fun destroy() {
        inAppSpeechHelper?.cancel()
        inAppSpeechHelper = null
    }
}
