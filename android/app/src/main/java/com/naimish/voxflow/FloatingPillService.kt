package com.naimish.voxflow

import android.Manifest
import android.animation.ValueAnimator
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.sin

class FloatingPillService : Service() {

    companion object {
        private const val CHANNEL_ID = "voxflow_overlay_channel"
        private const val NOTIFICATION_ID = 4091
        private const val ACTION_REFRESH_CONFIG = "com.naimish.voxflow.ACTION_REFRESH_CONFIG"
        private const val ACTION_HIDE_OVERLAY = "com.naimish.voxflow.ACTION_HIDE_OVERLAY"
        private const val ACTION_TOGGLE_BANK_MODE = "com.naimish.voxflow.ACTION_TOGGLE_BANK_MODE"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        private var activeInstance: FloatingPillService? = null

        fun pauseForBanking() {
            activeInstance?.applyBankModeState(paused = true)
        }

        fun resumeFromBanking() {
            activeInstance?.applyBankModeState(paused = false)
        }

        fun start(context: Context) {
            if (!Settings.canDrawOverlays(context)) return
            val intent = Intent(context, FloatingPillService::class.java)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, FloatingPillService::class.java))
        }

        fun refreshConfig(context: Context) {
            if (!isRunning) return
            val intent = Intent(context, FloatingPillService::class.java).apply {
                action = ACTION_REFRESH_CONFIG
            }
            context.startService(intent)
        }
    }

    private enum class OverlayState {
        IDLE,
        RECORDING,
        PROCESSING
    }

    private lateinit var windowManager: WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())
    private val bgExecutor = Executors.newSingleThreadExecutor()

    private var config: VoxFlowConfig = VoxFlowConfig()
    private var state: OverlayState = OverlayState.IDLE
    private var isShrunk: Boolean = false
    private var isSearchFocused: Boolean = false
    private var recordingStartedAtMs: Long = 0L
    private var targetAppPackage: String = ""

    private var speechHelper: VoxFlowSpeechHelper? = null

    private var edgePillRoot: FrameLayout? = null
    private var edgePillBody: LinearLayout? = null
    private var edgePillBars: MiniBarsView? = null
    private var edgeWarningDot: View? = null
    private var edgePillParams: WindowManager.LayoutParams? = null

    private var dockRoot: LinearLayout? = null
    private var captionCard: LinearLayout? = null
    private var captionBadge: TextView? = null
    private var captionContextBadge: TextView? = null
    private var captionText: TextView? = null
    private var pillRow: LinearLayout? = null
    private var cancelBtn: FrameLayout? = null
    private var lavenderCapsule: LinearLayout? = null
    private var waveformView: WaveformBarsView? = null
    private var timerText: TextView? = null
    private var whisperTag: TextView? = null
    private var statusText: TextView? = null
    private var doneBtn: FrameLayout? = null
    private var dockParams: WindowManager.LayoutParams? = null

    private var currentAmplitude: Float = 0.08f
    private var isHoldingPushToTalk: Boolean = false

    private val idleShrinkRunnable = Runnable {
        if (state == OverlayState.IDLE && config.shrinkIdle) {
            isShrunk = true
            applyIdlePillStyling()
        }
    }

    private val timerTickerRunnable = object : Runnable {
        override fun run() {
            if (state == OverlayState.RECORDING) {
                val sec = ((System.currentTimeMillis() - recordingStartedAtMs) / 1000L).toInt().coerceAtLeast(0)
                timerText?.text = String.format(Locale.US, "%d:%02d", sec / 60, sec % 60)
                if (sec >= 300) {
                    confirmAndInject()
                    return
                }
                mainHandler.postDelayed(this, 450L)
            }
        }
    }

    private val waveformRunnable = object : Runnable {
        override fun run() {
            if (state == OverlayState.RECORDING) {
                waveformView?.pushEnergy(currentAmplitude)
                currentAmplitude = (currentAmplitude * 0.82f).coerceAtLeast(0.08f)
                mainHandler.postDelayed(this, 33L)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        activeInstance = this
        BankShield.load(this)
        VoxFlowConfig.setOverlayActive(this, true)
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
        config = VoxFlowConfig.load(this)

        createNotificationChannel()
        startForegroundCompat(useMicrophone = false)

        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return
        }

        speechHelper = VoxFlowSpeechHelper(
            context = applicationContext,
            onPartial = { raw -> mainHandler.post { updateLiveDiffCaption(raw) } },
            onFinalSegment = { raw -> mainHandler.post { updateLiveDiffCaption(raw) } },
            onRmsLevel = { amp -> currentAmplitude = amp },
            onError = { fatal, msg ->
                mainHandler.post {
                    if (fatal) {
                        Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show()
                        cancelDictation()
                    }
                }
            }
        )

        VoxFlowAccessibilityService.onSearchFieldChanged = { isSearch ->
            mainHandler.post {
                isSearchFocused = isSearch
                if (state == OverlayState.IDLE) {
                    applyIdlePillStyling()
                }
            }
        }
        isSearchFocused = VoxFlowAccessibilityService.isFocusedSearchField

        if (!BankShield.isPaused) {
            buildEdgePillView()
            buildDockView()
            applyThemeAndConfig()
            scheduleIdleShrink()
        }

        VoxFlowBridgeEvents.emitBridgeEvent(
            capEvent = "overlayStart",
            domEvent = "voxflow:overlay-start",
            detail = JSONObject().put("active", true).put("fromService", true)
        )
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HIDE_OVERLAY -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_BANK_MODE -> {
                BankShield.toggle(this)
            }
            else -> {
                config = VoxFlowConfig.load(this)
                if (!BankShield.isPaused && edgePillRoot != null) {
                    applyThemeAndConfig()
                }
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        VoxFlowConfig.setOverlayActive(this, false)
        VoxFlowAccessibilityService.onSearchFieldChanged = null
        mainHandler.removeCallbacksAndMessages(null)
        speechHelper?.cancel()
        removeViewsSafely()
        bgExecutor.shutdownNow()
        VoxFlowBridgeEvents.emitBridgeEvent(
            capEvent = "overlayStop",
            domEvent = "voxflow:overlay-stop",
            detail = JSONObject().put("active", false).put("fromService", true)
        )
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
        super.onDestroy()
    }

    private fun startForegroundCompat(useMicrophone: Boolean) {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val micGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            val type = if (useMicrophone && micGranted) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            }
            try {
                startForeground(NOTIFICATION_ID, notification, type)
            } catch (_: SecurityException) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.overlay_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            setShowBadge(false)
            description = "Keeps the floating VoxFlow dictation pill ready over other apps."
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            101,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val hideIntent = PendingIntent.getService(
            this,
            102,
            Intent(this, FloatingPillService::class.java).setAction(ACTION_HIDE_OVERLAY),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val bankIntent = PendingIntent.getService(
            this,
            103,
            Intent(this, FloatingPillService::class.java).setAction(ACTION_TOGGLE_BANK_MODE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val paused = BankShield.isPaused
        val bankActionLabel = if (paused) "RESUME VOXFLOW" else "PAUSE FOR BANKING"
        val title = if (paused) "VoxFlow Paused (Bank-Safe)" else getString(R.string.overlay_notif_title)
        val body = if (paused) {
            "Overlay, mic & accessibility paused for banking/UPI."
        } else {
            getString(R.string.overlay_notif_text)
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_mic_pill)
            .setContentTitle(title)
            .setContentText(body)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openIntent)
            .addAction(0, bankActionLabel, bankIntent)
            .addAction(0, "Hide Pill", hideIntent)
            .build()
    }

    private fun refreshNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        nm?.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun applyBankModeState(paused: Boolean) {
        mainHandler.post {
            if (paused) {
                isHoldingPushToTalk = false
                state = OverlayState.IDLE
                mainHandler.removeCallbacks(timerTickerRunnable)
                mainHandler.removeCallbacks(waveformRunnable)
                cancelIdleShrink()
                speechHelper?.cancel()
                startForegroundCompat(useMicrophone = false)
                removeViewsSafely()
            } else {
                if (edgePillRoot == null && Settings.canDrawOverlays(this)) {
                    buildEdgePillView()
                    buildDockView()
                    applyThemeAndConfig()
                    scheduleIdleShrink()
                }
            }
            refreshNotification()
        }
    }

    private fun buildEdgePillView() {
        val metrics = resources.displayMetrics
        val screenW = metrics.widthPixels
        val screenH = metrics.heightPixels
        val marginPx = dp(12)

        val root = FrameLayout(this)
        val pillBody = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(8), dp(14), dp(8))
        }

        val miniBars = MiniBarsView(this)
        pillBody.addView(miniBars, LinearLayout.LayoutParams(dp(34), dp(22)))

        val pillLp = FrameLayout.LayoutParams(dp(74), dp(44)).apply {
            gravity = Gravity.CENTER
        }
        root.addView(pillBody, pillLp)

        val warnDot = View(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#C98218"))
                setStroke(dp(1), Color.WHITE)
            }
            visibility = if (VoxFlowAccessibilityService.isServiceEnabled(this@FloatingPillService)) View.GONE else View.VISIBLE
        }
        val dotLp = FrameLayout.LayoutParams(dp(10), dp(10)).apply {
            gravity = Gravity.TOP or Gravity.END
            topMargin = dp(2)
            marginEnd = dp(2)
        }
        root.addView(warnDot, dotLp)

        val initX = if (config.xEdge == "left") marginPx else (screenW - dp(84) - marginPx).coerceAtLeast(marginPx)
        val initY = (screenH * config.yRatio).roundToInt().coerceIn(dp(64), (screenH - dp(120)).coerceAtLeast(dp(80)))

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initX
            y = initY
        }

        attachPillTouchGesture(root, params)

        edgePillRoot = root
        edgePillBody = pillBody
        edgePillBars = miniBars
        edgeWarningDot = warnDot
        edgePillParams = params
        windowManager.addView(root, params)
    }

    private fun attachPillTouchGesture(target: View, params: WindowManager.LayoutParams) {
        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0
        var startY = 0
        var moved = false
        var holdTriggered = false
        val holdRunnable = Runnable {
            if (!moved && state == OverlayState.IDLE) {
                holdTriggered = true
                isHoldingPushToTalk = true
                startDictationFromOverlay()
            }
        }

        target.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    cancelIdleShrink()
                    if (isShrunk) {
                        isShrunk = false
                        applyIdlePillStyling()
                    }
                    downRawX = event.rawX
                    downRawY = event.rawY
                    startX = params.x
                    startY = params.y
                    moved = false
                    holdTriggered = false
                    isHoldingPushToTalk = false

                    val mode = config.interactionMode
                    if (mode == "hold" || mode == "both") {
                        val delay = if (mode == "hold") 160L else 340L
                        mainHandler.postDelayed(holdRunnable, delay)
                    }
                    true
                }

                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY
                    if (!moved && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                        if (!holdTriggered) {
                            moved = true
                            mainHandler.removeCallbacks(holdRunnable)
                        }
                    }
                    if (moved && state == OverlayState.IDLE) {
                        val metrics = resources.displayMetrics
                        val maxX = (metrics.widthPixels - target.width.coerceAtLeast(dp(74))).coerceAtLeast(0)
                        val maxY = (metrics.heightPixels - target.height.coerceAtLeast(dp(50))).coerceAtLeast(dp(48))
                        params.x = (startX + dx.roundToInt()).coerceIn(0, maxX)
                        params.y = (startY + dy.roundToInt()).coerceIn(dp(40), maxY)
                        try {
                            windowManager.updateViewLayout(target, params)
                        } catch (_: Exception) {}
                    }
                    true
                }

                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    mainHandler.removeCallbacks(holdRunnable)
                    if (holdTriggered && isHoldingPushToTalk) {
                        isHoldingPushToTalk = false
                        if (state == OverlayState.RECORDING) {
                            confirmAndInject()
                        }
                    } else if (moved) {
                        snapPillToEdge(target, params)
                        scheduleIdleShrink()
                    } else if (state == OverlayState.IDLE) {
                        if (config.interactionMode == "hold") {
                            Toast.makeText(applicationContext, "Hold pill while speaking", Toast.LENGTH_SHORT).show()
                            scheduleIdleShrink()
                        } else {
                            startDictationFromOverlay()
                        }
                    }
                    true
                }

                else -> false
            }
        }
    }

    private fun snapPillToEdge(target: View, params: WindowManager.LayoutParams) {
        val metrics = resources.displayMetrics
        val margin = dp(12)
        val pillW = target.width.coerceAtLeast(dp(76))
        val targetLeft = margin
        val targetRight = (metrics.widthPixels - pillW - margin).coerceAtLeast(margin)
        val snapLeft = (params.x + pillW / 2) < (metrics.widthPixels / 2)
        val destX = if (snapLeft) targetLeft else targetRight

        val startX = params.x
        ValueAnimator.ofInt(startX, destX).apply {
            duration = 260L
            interpolator = DecelerateInterpolator()
            addUpdateListener { anim ->
                params.x = anim.animatedValue as Int
                try {
                    if (target.isAttachedToWindow) {
                        windowManager.updateViewLayout(target, params)
                    }
                } catch (_: Exception) {}
            }
            start()
        }

        val yRatio = (params.y.toFloat() / metrics.heightPixels.toFloat()).coerceIn(0.12f, 0.85f)
        config = config.copy(xEdge = if (snapLeft) "left" else "right", yRatio = yRatio)
        VoxFlowConfig.save(this, config)
    }

    private fun buildDockView() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            visibility = View.GONE
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }

        val capCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(12))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#EB141418"))
                cornerRadius = dpF(18)
                setStroke(dp(1), Color.parseColor("#2EFFFFFF"))
            }
        }

        val capHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val badge = TextView(this).apply {
            text = "CLEANING IT UP"
            setTextColor(Color.parseColor("#21B8A6"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.08f
        }

        val ctxBadge = TextView(this).apply {
            text = "Auto-Type"
            setTextColor(Color.parseColor("#ABAAB5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            gravity = Gravity.END
        }

        capHeader.addView(badge, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        capHeader.addView(ctxBadge)

        val capBody = TextView(this).apply {
            text = "Listening…"
            setTextColor(Color.parseColor("#FAF8F5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            maxLines = 4
            ellipsize = TextUtils.TruncateAt.START
            setPadding(0, dp(5), 0, 0)
        }

        capCard.addView(capHeader)
        capCard.addView(capBody)

        val capLp = LinearLayout.LayoutParams(dp(312), LinearLayout.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = dp(10)
        }
        root.addView(capCard, capLp)

        // Draggable 3-Part Floating Pill: [Cancel] [Waveform] [Confirm]
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
        }

        val cBtn = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#E618181E"))
                setStroke(dp(1), Color.parseColor("#2EFFFFFF"))
            }
            setOnClickListener { cancelDictation() }
        }
        val cText = TextView(this).apply {
            text = "✕"
            setTextColor(Color.parseColor("#FAF8F5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            gravity = Gravity.CENTER
        }
        cBtn.addView(cText, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        row.addView(cBtn, LinearLayout.LayoutParams(dp(44), dp(44)).apply { marginEnd = dp(10) })

        val capsule = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(8), dp(14), dp(8))
        }

        val wf = WaveformBarsView(this)
        capsule.addView(wf, LinearLayout.LayoutParams(dp(98), dp(26)).apply { marginEnd = dp(10) })

        val tText = TextView(this).apply {
            text = "0:00"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            typeface = Typeface.MONOSPACE
        }
        capsule.addView(tText)

        val wTag = TextView(this).apply {
            text = "WHISPER"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 9.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(6), dp(2), dp(6), dp(2))
            visibility = View.GONE
        }
        capsule.addView(wTag, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { marginStart = dp(8) })

        val sText = TextView(this).apply {
            text = "Polishing…"
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            visibility = View.GONE
        }
        capsule.addView(sText)

        row.addView(capsule, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            dp(48)
        ))

        val dBtn = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#034F46"))
                setStroke(dp(1), Color.parseColor("#44FFFFFF"))
            }
            setOnClickListener { confirmAndInject() }
        }
        val dText = TextView(this).apply {
            text = "✓"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
        }
        dBtn.addView(dText, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        row.addView(dBtn, LinearLayout.LayoutParams(dp(44), dp(44)).apply { marginStart = dp(10) })

        root.addView(row)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = dp(30)
        }

        // Allow dragging the dock vertically/horizontally when tapping outside buttons
        attachDockDragGesture(root, params)

        dockRoot = root
        captionCard = capCard
        captionBadge = badge
        captionContextBadge = ctxBadge
        captionText = capBody
        pillRow = row
        cancelBtn = cBtn
        lavenderCapsule = capsule
        waveformView = wf
        timerText = tText
        whisperTag = wTag
        statusText = sText
        doneBtn = dBtn
        dockParams = params
        windowManager.addView(root, params)
    }

    private fun attachDockDragGesture(dock: View, params: WindowManager.LayoutParams) {
        val touchSlop = ViewConfiguration.get(this).scaledTouchSlop
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0
        var startY = 0
        var dragging = false

        dock.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    startX = params.x
                    startY = params.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downRawX
                    val dy = event.rawY - downRawY
                    if (!dragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                        dragging = true
                    }
                    if (dragging) {
                        params.x = (startX + dx.roundToInt())
                        params.y = (startY - dy.roundToInt()).coerceIn(dp(12), resources.displayMetrics.heightPixels - dp(160))
                        try {
                            windowManager.updateViewLayout(dock, params)
                        } catch (_: Exception) {}
                    }
                    true
                }
                else -> dragging
            }
        }
    }

    private fun applyThemeAndConfig() {
        applyIdlePillStyling()
        speechHelper?.updateWhisperMode(config.whisperMode)

        val dark = config.theme == "dark"
        lavenderCapsule?.background = GradientDrawable().apply {
            setColor(Color.parseColor(if (dark) "#2A213D" else "#E4D7FF"))
            cornerRadius = dpF(24)
            setStroke(dp(1), Color.parseColor(if (dark) "#449F91F5" else "#445644C4"))
        }
        val capTextColor = Color.parseColor(if (dark) "#FAF8F5" else "#141418")
        timerText?.setTextColor(capTextColor)
        statusText?.setTextColor(capTextColor)
        waveformView?.setBarColor(Color.parseColor(if (dark) "#C4BAFC" else "#5644C4"))
        whisperTag?.apply {
            visibility = if (config.whisperMode) View.VISIBLE else View.GONE
            setTextColor(Color.parseColor(if (dark) "#C4BAFC" else "#5644C4"))
            background = GradientDrawable().apply {
                setColor(Color.parseColor(if (dark) "#339F91F5" else "#225644C4"))
                cornerRadius = dpF(10)
            }
        }
    }

    private fun applyIdlePillStyling() {
        val dark = config.theme == "dark"
        val body = edgePillBody ?: return
        val bars = edgePillBars ?: return
        val compactDot = (isShrunk && config.shrinkDot) || (isSearchFocused && config.shrinkSearch && config.shrinkDot)
        val shrunk = isShrunk || (isSearchFocused && config.shrinkSearch)

        val scale = if (compactDot) 1f else (if (shrunk) config.size * 0.78f else config.size)
        val targetW = if (compactDot) dp(24) else dp(74)
        val targetH = if (compactDot) dp(24) else dp(44)

        body.layoutParams = (body.layoutParams as FrameLayout.LayoutParams).apply {
            width = targetW
            height = targetH
        }
        body.setPadding(
            if (compactDot) 0 else dp(14),
            if (compactDot) 0 else dp(8),
            if (compactDot) 0 else dp(14),
            if (compactDot) 0 else dp(8)
        )
        bars.visibility = if (compactDot) View.GONE else View.VISIBLE

        body.background = GradientDrawable().apply {
            if (compactDot) {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#034F46"))
                setStroke(dp(2), Color.parseColor(if (dark) "#FAF8F5" else "#FFFFFF"))
            } else {
                cornerRadius = dpF(22)
                setColor(Color.parseColor(if (dark) "#F0F5F4F0" else "#EB141418"))
                setStroke(dp(1), Color.parseColor(if (dark) "#55FFFFFF" else "#33FFFFFF"))
            }
        }
        bars.setBarColor(Color.parseColor(if (dark) "#0E0E11" else "#FAF8F5"))
        edgePillRoot?.animate()?.scaleX(scale)?.scaleY(scale)?.setDuration(180L)?.start()

        edgeWarningDot?.visibility = if (VoxFlowAccessibilityService.isServiceEnabled(this)) View.GONE else View.VISIBLE
    }

    private fun startDictationFromOverlay() {
        val micGranted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (!micGranted) {
            Toast.makeText(applicationContext, "Grant Microphone permission inside VoxFlow first", Toast.LENGTH_LONG).show()
            val intent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                putExtra(MainActivity.EXTRA_REQUEST_MIC, true)
            }
            startActivity(intent)
            return
        }

        targetAppPackage = VoxFlowAccessibilityService.activePackageName
        val appInfo = NativePolisher.inferAppContext(targetAppPackage, config.activeContextPill)

        state = OverlayState.RECORDING
        recordingStartedAtMs = System.currentTimeMillis()
        currentAmplitude = 0.16f
        cancelIdleShrink()
        startForegroundCompat(useMicrophone = true)
        triggerHaptic(14L)

        // Keep edgePillRoot attached (alpha=0) so hold-to-talk ACTION_UP never gets dropped
        edgePillRoot?.animate()?.alpha(0f)?.setDuration(120L)?.start()

        captionCard?.visibility = View.VISIBLE
        captionBadge?.text = "CLEANING IT UP"
        captionContextBadge?.text = if (VoxFlowAccessibilityService.isServiceEnabled(this)) {
            "${appInfo.appName} • Auto-Type"
        } else {
            "${appInfo.appName} • Clipboard"
        }
        captionText?.text = "Listening…"

        cancelBtn?.visibility = View.VISIBLE
        doneBtn?.visibility = View.VISIBLE
        waveformView?.visibility = View.VISIBLE
        timerText?.visibility = View.VISIBLE
        timerText?.text = "0:00"
        whisperTag?.visibility = if (config.whisperMode) View.VISIBLE else View.GONE
        statusText?.visibility = View.GONE

        dockRoot?.visibility = View.VISIBLE
        dockRoot?.alpha = 0f
        dockRoot?.translationY = dpF(20)
        dockRoot?.animate()?.alpha(1f)?.translationY(0f)?.setDuration(180L)?.start()

        speechHelper?.start(config.lang, config.whisperMode)
        mainHandler.post(timerTickerRunnable)
        mainHandler.post(waveformRunnable)
    }

    private fun updateLiveDiffCaption(rawText: String) {
        if (state != OverlayState.RECORDING) return
        if (rawText.isBlank()) {
            captionText?.text = "Listening…"
        } else {
            captionText?.text = NativePolisher.buildLiveStrikethroughSpan(rawText)
        }
    }

    private fun cancelDictation() {
        isHoldingPushToTalk = false
        speechHelper?.cancel()
        triggerHaptic(8L)
        restoreIdlePill()
    }

    private fun confirmAndInject() {
        if (state != OverlayState.RECORDING) return
        isHoldingPushToTalk = false
        state = OverlayState.PROCESSING
        mainHandler.removeCallbacks(timerTickerRunnable)
        mainHandler.removeCallbacks(waveformRunnable)

        val durationSec = ((System.currentTimeMillis() - recordingStartedAtMs) / 1000f).coerceAtLeast(1f)
        val rawText = speechHelper?.stop().orEmpty().trim()
        triggerHaptic(12L)

        if (rawText.isEmpty()) {
            statusText?.text = "No speech caught"
            statusText?.visibility = View.VISIBLE
            waveformView?.visibility = View.GONE
            timerText?.visibility = View.GONE
            whisperTag?.visibility = View.GONE
            cancelBtn?.visibility = View.GONE
            doneBtn?.visibility = View.GONE
            mainHandler.postDelayed({ restoreIdlePill() }, 850L)
            return
        }

        waveformView?.visibility = View.GONE
        timerText?.visibility = View.GONE
        whisperTag?.visibility = View.GONE
        cancelBtn?.visibility = View.GONE
        doneBtn?.visibility = View.GONE
        statusText?.text = if (config.useGemini && config.geminiApiKey.isNotBlank()) "Polishing with AI…" else "Polishing…"
        statusText?.visibility = View.VISIBLE

        val cfgSnapshot = config
        val pkgSnapshot = targetAppPackage

        bgExecutor.execute {
            val result = NativePolisher.polishWithOptionalGemini(rawText, cfgSnapshot, pkgSnapshot, durationSec)
            mainHandler.post {
                val inj = VoxFlowAccessibilityService.injectText(
                    context = this,
                    text = result.polished,
                    replaceSelection = false,
                    autoCopy = cfgSnapshot.autoCopy
                )

                captionBadge?.text = if (inj.method == "accessibility") "AUTO-TYPED" else "COPIED"
                captionText?.text = result.polished
                statusText?.text = when {
                    inj.method == "accessibility" -> "Typed into ${result.appName} ✓"
                    inj.ok -> "Copied to clipboard ✓"
                    else -> "Ready ✓"
                }

                if (!cfgSnapshot.zeroDataRetention && result.polished.isNotEmpty()) {
                    val record = PendingOverlayTranscript(
                        rawText = result.raw,
                        polished = result.polished,
                        removedFillersCount = result.removedFillersCount,
                        rephrasesFixedCount = result.rephrasesFixedCount,
                        wordCount = result.wordCount,
                        wpm = result.wpm,
                        tone = result.tone,
                        appId = result.appId,
                        appName = result.appName,
                        category = result.category,
                        packageName = pkgSnapshot,
                        alreadyInjected = true,
                        createdAt = System.currentTimeMillis()
                    )
                    if (VoxFlowBridgeEvents.isWebReady()) {
                        VoxFlowBridgeEvents.emitBridgeEvent(
                            capEvent = "overlayTranscript",
                            domEvent = "voxflow:overlay-transcript",
                            detail = record.toJson()
                        )
                    } else {
                        VoxFlowConfig.enqueuePendingTranscript(this, record)
                    }
                }

                triggerHaptic(18L)
                mainHandler.postDelayed({ restoreIdlePill() }, 1050L)
            }
        }
    }

    private fun restoreIdlePill() {
        state = OverlayState.IDLE
        mainHandler.removeCallbacks(timerTickerRunnable)
        mainHandler.removeCallbacks(waveformRunnable)
        startForegroundCompat(useMicrophone = false)

        dockRoot?.animate()?.alpha(0f)?.setDuration(150L)?.withEndAction {
            dockRoot?.visibility = View.GONE
        }?.start()

        edgePillRoot?.animate()?.alpha(1f)?.setDuration(180L)?.start()
        applyIdlePillStyling()
        scheduleIdleShrink()
    }

    private fun scheduleIdleShrink() {
        mainHandler.removeCallbacks(idleShrinkRunnable)
        if (config.shrinkIdle) {
            mainHandler.postDelayed(idleShrinkRunnable, 5000L)
        }
    }

    private fun cancelIdleShrink() {
        mainHandler.removeCallbacks(idleShrinkRunnable)
    }

    private fun triggerHaptic(ms: Long) {
        if (!config.haptics) return
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            vibrator?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: Exception) {}
    }

    private fun removeViewsSafely() {
        try {
            edgePillRoot?.let { if (it.isAttachedToWindow) windowManager.removeView(it) }
        } catch (_: Exception) {}
        try {
            dockRoot?.let { if (it.isAttachedToWindow) windowManager.removeView(it) }
        } catch (_: Exception) {}
        edgePillRoot = null
        dockRoot = null
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).roundToInt()

    private fun dpF(value: Int): Float =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics)

    private class MiniBarsView(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#FAF8F5")
            style = Paint.Style.FILL
        }
        private val heights = floatArrayOf(0.42f, 0.88f, 0.62f, 0.48f)
        private val rect = RectF()

        fun setBarColor(color: Int) {
            paint.color = color
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val barW = w / 7f
            val gap = barW
            for (i in heights.indices) {
                val bh = h * heights[i]
                val left = i * (barW + gap)
                val top = (h - bh) / 2f
                rect.set(left, top, left + barW, top + bh)
                canvas.drawRoundRect(rect, barW / 2f, barW / 2f, paint)
            }
        }
    }

    private class WaveformBarsView(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#5644C4")
            style = Paint.Style.FILL
        }
        private val levels = FloatArray(7) { 0.16f }
        private val rect = RectF()
        private var phase = 0f

        fun setBarColor(color: Int) {
            paint.color = color
            invalidate()
        }

        fun pushEnergy(energy: Float) {
            phase += 0.42f
            val e = energy.coerceIn(0.08f, 1f)
            val weights = floatArrayOf(0.55f, 0.8f, 1f, 0.92f, 1f, 0.78f, 0.52f)
            for (i in levels.indices) {
                val wave = 0.85f + 0.15f * sin(phase + i * 0.9f)
                val target = (e * weights[i] * wave).coerceIn(0.14f, 1f)
                levels[i] = levels[i] * 0.45f + target * 0.55f
            }
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val count = levels.size
            val barW = w / (count * 2f - 1f)
            for (i in 0 until count) {
                val bh = (h * levels[i]).coerceAtLeast(barW * 1.4f)
                val left = i * barW * 2f
                val top = (h - bh) / 2f
                rect.set(left, top, left + barW, top + bh)
                canvas.drawRoundRect(rect, barW / 2f, barW / 2f, paint)
            }
        }
    }
}
