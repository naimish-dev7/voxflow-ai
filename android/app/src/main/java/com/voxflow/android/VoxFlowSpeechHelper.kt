package com.voxflow.android

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

class VoxFlowSpeechHelper(
    private val context: Context,
    private val onPartial: (combinedRaw: String) -> Unit,
    private val onFinalSegment: (combinedRaw: String) -> Unit,
    private val onRmsLevel: (normalized01: Float) -> Unit,
    private val onError: (fatal: Boolean, message: String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var active = false
    private var whisperMode = false
    private var langTag = "en-US"
    private var accumulatedFinal = StringBuilder()
    private var latestPartial = ""

    fun start(lang: String, whisper: Boolean): Boolean {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            onError(true, "Speech recognition service unavailable on this device")
            return false
        }
        stop()
        active = true
        whisperMode = whisper
        langTag = VoxFlowConfig.resolveRecognitionLang(lang)
        accumulatedFinal.clear()
        latestPartial = ""

        mainHandler.post {
            if (active) startRecognizerCycle()
        }
        return true
    }

    fun updateWhisperMode(enabled: Boolean) {
        whisperMode = enabled
    }

    fun getCurrentRawText(): String {
        val fin = accumulatedFinal.toString().trim()
        val part = latestPartial.trim()
        return listOf(fin, part).filter { it.isNotEmpty() }.joinToString(" ").trim()
    }

    fun stop(): String {
        val snapshot = getCurrentRawText()
        active = false
        mainHandler.removeCallbacksAndMessages(null)
        mainHandler.post { destroyRecognizer() }
        return snapshot
    }

    fun cancel() {
        active = false
        accumulatedFinal.clear()
        latestPartial = ""
        mainHandler.removeCallbacksAndMessages(null)
        mainHandler.post { destroyRecognizer() }
    }

    private fun startRecognizerCycle() {
        if (!active) return
        destroyRecognizer()

        val sr = try {
            SpeechRecognizer.createSpeechRecognizer(context)
        } catch (_: Exception) {
            onError(true, "Unable to initialize Android SpeechRecognizer")
            active = false
            return
        }
        recognizer = sr

        sr.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onBufferReceived(buffer: ByteArray?) {}

            override fun onRmsChanged(rmsdB: Float) {
                if (!active) return
                // SpeechRecognizer rmsdB typically spans -2f..10f
                val normalized = ((rmsdB + 2f) / 12f).coerceIn(0.05f, 1f)
                val boosted = if (whisperMode) (normalized * 1.45f).coerceAtMost(1f) else normalized
                onRmsLevel(boosted)
            }

            override fun onPartialResults(partialResults: Bundle?) {
                if (!active) return
                val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val text = matches?.firstOrNull()?.trim().orEmpty()
                if (text.isNotEmpty()) {
                    latestPartial = text
                    onPartial(getCurrentRawText())
                }
            }

            override fun onResults(results: Bundle?) {
                if (!active) return
                val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val text = matches?.firstOrNull()?.trim().orEmpty()
                if (text.isNotEmpty()) {
                    if (accumulatedFinal.isNotEmpty()) accumulatedFinal.append(' ')
                    accumulatedFinal.append(text)
                }
                latestPartial = ""
                onFinalSegment(getCurrentRawText())
                scheduleNextCycle(120L)
            }

            override fun onEndOfSpeech() {}

            override fun onError(error: Int) {
                if (!active) return
                when (error) {
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> {
                        active = false
                        onError(true, "Microphone permission is required")
                    }
                    SpeechRecognizer.ERROR_NO_MATCH,
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {
                        if (latestPartial.isNotBlank()) {
                            if (accumulatedFinal.isNotEmpty()) accumulatedFinal.append(' ')
                            accumulatedFinal.append(latestPartial.trim())
                            latestPartial = ""
                            onFinalSegment(getCurrentRawText())
                        }
                        scheduleNextCycle(180L)
                    }
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> {
                        scheduleNextCycle(320L)
                    }
                    SpeechRecognizer.ERROR_CLIENT -> {
                        scheduleNextCycle(260L)
                    }
                    else -> {
                        // Retry briefly on transient network/audio errors
                        scheduleNextCycle(450L)
                    }
                }
            }

            override fun onEvent(eventType: Int, params: Bundle?) {}
        })

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, langTag)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 3000L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
        }

        try {
            sr.startListening(intent)
        } catch (_: Exception) {
            onError(true, "Failed to start Android speech capture")
            active = false
        }
    }

    private fun scheduleNextCycle(delayMs: Long) {
        if (!active) return
        mainHandler.postDelayed({
            if (active) startRecognizerCycle()
        }, delayMs)
    }

    private fun destroyRecognizer() {
        val sr = recognizer ?: return
        recognizer = null
        try {
            sr.cancel()
        } catch (_: Exception) {}
        try {
            sr.destroy()
        } catch (_: Exception) {}
    }
}
