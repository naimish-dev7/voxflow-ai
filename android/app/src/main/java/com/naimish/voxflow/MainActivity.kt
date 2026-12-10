package com.naimish.voxflow

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.getcapacitor.BridgeActivity
import java.net.URLEncoder

class MainActivity : BridgeActivity() {

    companion object {
        const val EXTRA_REQUEST_MIC = "voxflow_request_mic"
    }

    private lateinit var jsBridge: VoxFlowJsBridge
    private var pendingStartOverlayAfterNotifPerm = false

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        if (pendingStartOverlayAfterNotifPerm) {
            pendingStartOverlayAfterNotifPerm = false
            FloatingPillService.start(this)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(VoxFlowBridgePlugin::class.java)
        super.onCreate(savedInstanceState)

        applySystemBarsTheme(VoxFlowConfig.load(this).theme)

        jsBridge = VoxFlowJsBridge(this)
        val wv = bridge?.webView
        if (wv != null) {
            wv.addJavascriptInterface(jsBridge, "VoxFlowAndroid")
            VoxFlowBridgeEvents.attachWebView(wv)
        }

        handleShareOrMicIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareOrMicIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
        VoxFlowBridgeEvents.flushPendingTranscripts(this)
    }

    override fun onDestroy() {
        VoxFlowBridgeEvents.setWebReady(false)
        VoxFlowBridgeEvents.attachWebView(null)
        if (::jsBridge.isInitialized) {
            jsBridge.destroy()
        }
        super.onDestroy()
    }

    fun applySystemBarsTheme(theme: String) {
        val dark = theme == "dark"
        val bg = Color.parseColor(if (dark) "#0E0E11" else "#FAF8F5")
        window.statusBarColor = bg
        window.navigationBarColor = bg
        bridge?.webView?.setBackgroundColor(bg)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }

    fun requestAudioPermissionFromBridge() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
            return
        }
        audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }

    fun ensureNotificationPermissionAndStartOverlay() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val notifGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!notifGranted) {
                pendingStartOverlayAfterNotifPerm = true
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                return
            }
        }
        FloatingPillService.start(this)
    }

    private fun handleShareOrMicIntent(incoming: Intent?) {
        if (incoming == null) return
        if (incoming.getBooleanExtra(EXTRA_REQUEST_MIC, false)) {
            requestAudioPermissionFromBridge()
        }
        if (incoming.action == Intent.ACTION_SEND && incoming.type == "text/plain") {
            val sharedText = incoming.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
            val sharedSubject = incoming.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
            if (sharedText.isNotEmpty() || sharedSubject.isNotEmpty()) {
                val baseUrl = bridge?.localUrl ?: "https://localhost"
                val encText = URLEncoder.encode(sharedText, "UTF-8")
                val encTitle = URLEncoder.encode(sharedSubject, "UTF-8")
                bridge?.webView?.post {
                    bridge?.webView?.loadUrl("$baseUrl/?shared=1&title=$encTitle&text=$encText")
                }
            }
        }
    }
}
