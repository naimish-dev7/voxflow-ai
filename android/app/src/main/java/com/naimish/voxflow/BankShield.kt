package com.naimish.voxflow

import android.content.ComponentName
import android.content.Context
import android.service.quicksettings.TileService

/**
 * Banking-Safe Shield for VoxFlow.
 * Manual kill switch (Quick Settings Tile / Notification action) OR automatic
 * foreground detection of UPI/banking apps immediately removes the floating
 * overlay, cancels audio capture, and pauses Accessibility actions.
 */
object BankShield {
    private const val PREFS = "voxflow_bank_shield"
    private const val KEY_PAUSED = "paused_for_banking"

    val BANKING_PACKAGES = setOf(
        "com.google.android.apps.nbu.paisa.user", // Google Pay
        "com.phonepe.app",                        // PhonePe
        "net.one97.paytm",                        // Paytm
        "com.sbi.lotusintouch"                    // YONO SBI
    )

    @Volatile
    var isPaused: Boolean = false
        private set

    @Volatile
    var autoPausedByPackage: String? = null
        private set

    fun load(context: Context): Boolean {
        val sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        isPaused = sp.getBoolean(KEY_PAUSED, false)
        return isPaused
    }

    private fun save(context: Context, paused: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_PAUSED, paused)
            .apply()
    }

    fun setPausedManual(context: Context, paused: Boolean) {
        autoPausedByPackage = null
        isPaused = paused
        save(context, paused)

        if (paused) {
            FloatingPillService.pauseForBanking()
        } else {
            FloatingPillService.resumeFromBanking()
        }

        requestTileUpdate(context)
    }

    fun toggle(context: Context) {
        setPausedManual(context, !isPaused)
    }

    fun onForegroundPackageChanged(context: Context, pkg: String) {
        if (pkg == context.packageName) return
        val isBankApp = pkg in BANKING_PACKAGES

        if (isBankApp && !isPaused) {
            autoPausedByPackage = pkg
            isPaused = true
            FloatingPillService.pauseForBanking()
            requestTileUpdate(context)
        } else if (!isBankApp && autoPausedByPackage != null && pkg != autoPausedByPackage) {
            val savedManual = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(KEY_PAUSED, false)
            autoPausedByPackage = null
            if (!savedManual) {
                isPaused = false
                FloatingPillService.resumeFromBanking()
                requestTileUpdate(context)
            }
        }
    }

    fun requestTileUpdate(context: Context) {
        try {
            TileService.requestListeningState(
                context,
                ComponentName(context, BankModeTileService::class.java)
            )
        } catch (_: Throwable) {
        }
    }
}
