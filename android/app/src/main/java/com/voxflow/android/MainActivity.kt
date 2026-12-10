package com.voxflow.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.net.URLEncoder

class MainActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_REQUEST_MIC = "voxflow_request_mic"
        private const val APP_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$APP_HOST/index.html"
    }

    private lateinit var webView: WebView
    private lateinit var jsBridge: VoxFlowJsBridge
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingStartOverlayAfterNotifPerm = false

    private val audioPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val req = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (req != null) {
            if (granted) req.grant(req.resources) else req.deny()
        }
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { _ ->
        if (pendingStartOverlayAfterNotifPerm) {
            pendingStartOverlayAfterNotifPerm = false
            FloatingOverlayService.start(this)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, true)
        window.statusBarColor = Color.parseColor("#FAF8F5")
        window.navigationBarColor = Color.parseColor("#FAF8F5")

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#FAF8F5"))
        }
        setContentView(webView)

        jsBridge = VoxFlowJsBridge(this)
        VoxFlowBridgeEvents.attachWebView(webView)
        VoxFlowBridgeEvents.setWebReady(false)

        configureWebView()
        onBackPressedDispatcher.addCallback(this) {
            if (webView.canGoBack()) {
                webView.goBack()
            } else {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
        }

        val initialUrl = resolveIntentUrl(intent)
        webView.loadUrl(initialUrl)

        if (intent?.getBooleanExtra(EXTRA_REQUEST_MIC, false) == true) {
            requestAudioPermissionFromBridge()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.getBooleanExtra(EXTRA_REQUEST_MIC, false)) {
            requestAudioPermissionFromBridge()
        }
        if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            webView.loadUrl(resolveIntentUrl(intent))
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        if (VoxFlowBridgeEvents.isWebReady()) {
            VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
            VoxFlowBridgeEvents.flushPendingTranscripts(this)
        }
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        VoxFlowBridgeEvents.setWebReady(false)
        VoxFlowBridgeEvents.attachWebView(null)
        jsBridge.destroy()
        webView.destroy()
        super.onDestroy()
    }

    fun applySystemBarsTheme(theme: String) {
        val dark = theme == "dark"
        val bg = Color.parseColor(if (dark) "#0E0E11" else "#FAF8F5")
        window.statusBarColor = bg
        window.navigationBarColor = bg
        webView.setBackgroundColor(bg)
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
        FloatingOverlayService.start(this)
    }

    private fun resolveIntentUrl(intent: Intent?): String {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
            val sharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().trim()
            if (sharedText.isNotEmpty() || sharedSubject.isNotEmpty()) {
                val encText = URLEncoder.encode(sharedText, "UTF-8")
                val encTitle = URLEncoder.encode(sharedSubject, "UTF-8")
                return "$START_URL?shared=1&title=$encTitle&text=$encText"
            }
        }
        return START_URL
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
            textZoom = 100
        }

        webView.addJavascriptInterface(jsBridge, "VoxFlowAndroid")

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_HOST)
            .addPathHandler("/", AssetsWwwPathHandler())
            .build()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url ?: return false
                if (url.host == APP_HOST) return false
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, url))
                    true
                } catch (_: Exception) {
                    false
                }
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                VoxFlowBridgeEvents.setWebReady(true)
                VoxFlowBridgeEvents.notifyPermissionSnapshot(this@MainActivity)
                VoxFlowBridgeEvents.flushPendingTranscripts(this@MainActivity)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!wantsAudio) {
                    request.deny()
                    return
                }
                val hasMic = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
                if (hasMic) {
                    request.grant(request.resources)
                } else {
                    pendingWebPermissionRequest = request
                    audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
        }
    }

    private inner class AssetsWwwPathHandler : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse? {
            val cleaned = path.trimStart('/').ifEmpty { "index.html" }
            if (cleaned.contains("..")) {
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }

            val assetPath = "www/$cleaned"
            var resolvedPath = assetPath
            val openStream = try {
                assets.open(assetPath)
            } catch (_: Exception) {
                resolvedPath = "www/index.html"
                try {
                    assets.open(resolvedPath)
                } catch (_: Exception) {
                    null
                }
            } ?: return null

            val mime = guessMimeType(resolvedPath)
            val encoding = if (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("xml")) "utf-8" else null
            return WebResourceResponse(mime, encoding, openStream)
        }

        private fun guessMimeType(path: String): String {
            val lower = path.lowercase()
            return when {
                lower.endsWith(".html") -> "text/html"
                lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
                lower.endsWith(".css") -> "text/css"
                lower.endsWith(".svg") -> "image/svg+xml"
                lower.endsWith(".png") -> "image/png"
                lower.endsWith(".ico") -> "image/x-icon"
                lower.endsWith(".webmanifest") || lower.endsWith(".json") -> "application/json"
                lower.endsWith(".woff2") -> "font/woff2"
                else -> "application/octet-stream"
            }
        }
    }
}
