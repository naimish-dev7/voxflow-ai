package com.naimish.voxflow

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "VoxFlowBridge")
class VoxFlowBridgePlugin : Plugin() {

    override fun load() {
        super.load()
        VoxFlowBridgeEvents.attachPlugin(this)
    }

    override fun handleOnDestroy() {
        VoxFlowBridgeEvents.attachPlugin(null)
        super.handleOnDestroy()
    }

    fun emitCapacitorEvent(eventName: String, detail: JSONObject) {
        val data = try {
            JSObject(detail.toString())
        } catch (_: Exception) {
            JSObject()
        }
        notifyListeners(eventName, data)
    }

    @PluginMethod
    fun checkOverlayPermission(call: PluginCall) {
        VoxFlowBridgeEvents.markWebReadyAndFlush(context)
        val granted = Settings.canDrawOverlays(context)
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun requestOverlayPermission(call: PluginCall) {
        val already = Settings.canDrawOverlays(context)
        if (!already) {
            activity?.runOnUiThread {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:${context.packageName}")
                ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
                try {
                    activity?.startActivity(intent)
                } catch (_: Exception) {
                    activity?.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION))
                }
            }
        }
        call.resolve(JSObject().put("granted", already).put("opened", !already))
    }

    @PluginMethod
    fun checkAccessibilityPermission(call: PluginCall) {
        VoxFlowBridgeEvents.markWebReadyAndFlush(context)
        val enabled = VoxFlowAccessibilityService.isServiceEnabled(context)
        call.resolve(JSObject().put("granted", enabled))
    }

    @PluginMethod
    fun requestAccessibilitySettings(call: PluginCall) {
        val enabled = VoxFlowAccessibilityService.isServiceEnabled(context)
        activity?.runOnUiThread {
            val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                activity?.startActivity(intent)
            } catch (_: Exception) {}
        }
        call.resolve(JSObject().put("granted", enabled).put("opened", true))
    }

    @PluginMethod
    fun checkMicrophonePermission(call: PluginCall) {
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        call.resolve(JSObject().put("granted", granted))
    }

    @PluginMethod
    fun requestMicrophonePermission(call: PluginCall) {
        val granted = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            val act = activity
            if (act is MainActivity) {
                act.runOnUiThread { act.requestAudioPermissionFromBridge() }
            }
        }
        call.resolve(JSObject().put("granted", granted).put("requested", !granted))
    }

    @PluginMethod
    fun checkBatteryOptimization(call: PluginCall) {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignored = pm.isIgnoringBatteryOptimizations(context.packageName)
        call.resolve(JSObject().put("granted", ignored))
    }

    @PluginMethod
    fun requestBatteryOptimization(call: PluginCall) {
        val pm = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val ignored = pm.isIgnoringBatteryOptimizations(context.packageName)
        if (!ignored) {
            activity?.runOnUiThread {
                val intent = Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:${context.packageName}")
                )
                try {
                    activity?.startActivity(intent)
                } catch (_: Exception) {
                    try {
                        activity?.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                    } catch (_: Exception) {}
                }
            }
        }
        call.resolve(JSObject().put("granted", ignored).put("opened", !ignored))
    }

    @PluginMethod
    fun startOverlay(call: PluginCall) {
        if (!Settings.canDrawOverlays(context)) {
            call.resolve(
                JSObject()
                    .put("active", false)
                    .put("ok", false)
                    .put("permissionRequired", true)
            )
            return
        }
        val payloadStr = call.data?.toString()
        if (!payloadStr.isNullOrBlank() && payloadStr != "{}") {
            VoxFlowConfig.saveFromJson(context, payloadStr)
        }
        activity?.runOnUiThread {
            val act = activity
            if (act is MainActivity) {
                act.ensureNotificationPermissionAndStartOverlay()
            } else {
                FloatingPillService.start(context)
            }
        }
        call.resolve(JSObject().put("active", true).put("ok", true))
    }

    @PluginMethod
    fun stopOverlay(call: PluginCall) {
        activity?.runOnUiThread {
            FloatingPillService.stop(context)
        }
        call.resolve(JSObject().put("active", false).put("ok", true))
    }

    @PluginMethod
    fun isOverlayActive(call: PluginCall) {
        val active = FloatingPillService.isRunning || VoxFlowConfig.isOverlayActive(context)
        call.resolve(JSObject().put("active", active))
    }

    @PluginMethod
    fun syncBubbleConfig(call: PluginCall) {
        VoxFlowBridgeEvents.markWebReadyAndFlush(context)
        val payloadStr = call.data?.toString()
        if (payloadStr.isNullOrBlank()) {
            call.resolve(JSObject().put("synced", false))
            return
        }
        val cfg = VoxFlowConfig.saveFromJson(context, payloadStr)
        activity?.runOnUiThread {
            val act = activity
            if (act is MainActivity) {
                act.applySystemBarsTheme(cfg.theme)
            }
            if (FloatingPillService.isRunning) {
                FloatingPillService.refreshConfig(context)
            }
        }
        call.resolve(JSObject().put("synced", true).put("theme", cfg.theme))
    }

    @PluginMethod
    fun injectText(call: PluginCall) {
        val text = call.getString("text").orEmpty()
        val replace = call.getBoolean("replaceSelection", false) ?: false
        val cfg = VoxFlowConfig.load(context)
        val result = VoxFlowAccessibilityService.injectText(
            context = context,
            text = text,
            replaceSelection = replace,
            autoCopy = cfg.autoCopy
        )
        val res = JSObject().apply {
            put("ok", result.ok)
            put("method", result.method)
            if (result.error != null) put("error", result.error)
        }
        call.resolve(res)
    }
}
