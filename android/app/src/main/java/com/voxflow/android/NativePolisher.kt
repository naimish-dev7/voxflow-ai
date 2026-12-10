package com.voxflow.android

import android.graphics.Color
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StrikethroughSpan
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.Locale
import java.util.regex.Pattern

data class PolishResult(
    val raw: String,
    val polished: String,
    val removedFillersCount: Int,
    val rephrasesFixedCount: Int,
    val wordCount: Int,
    val wpm: Int,
    val tone: String,
    val appId: String,
    val appName: String,
    val category: String
)

object NativePolisher {

    private val FILLER_REGEX = Regex(
        """\b(?:um+|uh+|uhh+|erm+|ah+|hmm+|you know|sort of|kind of|matlab|literally|basically)\b""",
        RegexOption.IGNORE_CASE
    )

    private val CONTEXTUAL_LIKE_REGEX = Regex(
        """(?<=^|\s)like(?=\s+(?:we|i|you|they|he|she|it|let|let's|the|a|an|this|that|um|uh)\b)""",
        RegexOption.IGNORE_CASE
    )

    private val STUTTER_REGEX = Regex("""\b([a-zA-Z]{1,12})\s+\1\b""", RegexOption.IGNORE_CASE)

    private val CORRECTION_MARKERS = listOf(
        "actually make that",
        "wait no",
        "no wait",
        "sorry i mean",
        "i mean",
        "scratch that",
        "let me rephrase",
        "nahi nahi"
    )

    private val BRAND_NORMALIZATION = mapOf(
        "voxflow" to "VoxFlow",
        "vox flow" to "VoxFlow",
        "github" to "GitHub",
        "typescript" to "TypeScript",
        "javascript" to "JavaScript",
        "bengaluru" to "Bengaluru",
        "aadhaar" to "Aadhaar",
        "phonepe" to "PhonePe",
        "gpay" to "GPay",
        "paytm" to "Paytm",
        "upi" to "UPI",
        "whatsapp" to "WhatsApp",
        "kubernetes" to "Kubernetes",
        "vercel" to "Vercel",
        "android" to "Android"
    )

    data class AppTargetInfo(
        val appId: String,
        val appName: String,
        val category: String
    )

    fun inferAppContext(packageName: String, activePill: String): AppTargetInfo {
        val pkg = packageName.lowercase(Locale.ROOT)
        return when {
            pkg.contains("whatsapp") -> AppTargetInfo("whatsapp", "WhatsApp", "personal")
            pkg.contains("telegram") -> AppTargetInfo("telegram", "Telegram", "personal")
            pkg.contains("instagram") -> AppTargetInfo("instagram", "Instagram", "personal")
            pkg.contains("messaging") || pkg.contains("mms") -> AppTargetInfo("messages", "Messages", "personal")
            pkg.contains("slack") -> AppTargetInfo("slack", "Slack", "work")
            pkg.contains("teams") -> AppTargetInfo("teams", "Microsoft Teams", "work")
            pkg.contains("discord") -> AppTargetInfo("discord", "Discord", "personal")
            pkg.contains("gm") || pkg.contains("outlook") || pkg.contains("mail") -> AppTargetInfo("gmail", "Email", "email")
            pkg.contains("termux") || pkg.contains("github") -> AppTargetInfo("dev", "Dev Tool", "dev")
            pkg.contains("chrome") || pkg.contains("browser") -> AppTargetInfo("browser", "Browser", "other")
            pkg.contains("keep") || pkg.contains("notes") -> AppTargetInfo("notes", "Notes", "other")
            activePill == "email" -> AppTargetInfo("email", "Email", "email")
            activePill == "chat" -> AppTargetInfo("chat", "Chat", "personal")
            activePill == "dev" -> AppTargetInfo("dev", "Dev", "dev")
            else -> AppTargetInfo(
                appId = if (pkg.isNotEmpty()) pkg.substringAfterLast('.') else "android-overlay",
                appName = if (pkg.isNotEmpty()) pkg.substringAfterLast('.').replaceFirstChar { it.uppercase() } else "Android App",
                category = "other"
            )
        }
    }

    fun buildLiveStrikethroughSpan(rawText: String): SpannableStringBuilder {
        val builder = SpannableStringBuilder(rawText)
        val strikeColor = Color.parseColor("#F27266")

        FILLER_REGEX.findAll(rawText).forEach { match ->
            builder.setSpan(
                StrikethroughSpan(),
                match.range.first,
                match.range.last + 1,
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
            )
            builder.setSpan(
                ForegroundColorSpan(strikeColor),
                match.range.first,
                match.range.last + 1,
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE
            )
        }
        return builder
    }

    fun polishOffline(
        rawSpeech: String,
        config: VoxFlowConfig,
        packageName: String,
        durationSec: Float
    ): PolishResult {
        val raw = rawSpeech.trim()
        val appInfo = inferAppContext(packageName, config.activeContextPill)
        val tone = when (config.activeContextPill) {
            "email" -> "formal"
            "chat" -> "casual"
            "dev" -> "dev"
            else -> config.styles[appInfo.category] ?: "neutral"
        }

        if (raw.isEmpty()) {
            return PolishResult(raw, "", 0, 0, 0, 0, tone, appInfo.appId, appInfo.appName, appInfo.category)
        }

        var working = raw
        var removedFillers = 0
        var rephrasesFixed = 0

        // 1. Resolve mid-sentence course corrections ("... X wait no Y ..." -> "... Y ...")
        for (marker in CORRECTION_MARKERS) {
            val pattern = Regex("""\b\S+(?:\s+\S+){0,3}\s+${Regex.escape(marker)}\s+""", RegexOption.IGNORE_CASE)
            val before = working
            working = pattern.replace(working, "")
            if (working != before) rephrasesFixed += 1
        }

        // 2. Strip fillers and stutters
        val fillerMatches = FILLER_REGEX.findAll(working).count()
        removedFillers += fillerMatches
        working = FILLER_REGEX.replace(working, " ")

        val likeMatches = CONTEXTUAL_LIKE_REGEX.findAll(working).count()
        removedFillers += likeMatches
        working = CONTEXTUAL_LIKE_REGEX.replace(working, " ")

        working = STUTTER_REGEX.replace(working) { mr ->
            removedFillers += 1
            mr.groupValues[1]
        }

        working = working.replace(Regex("""\s{2,}"""), " ").trim()

        // 3. Apply custom snippets
        for (snippet in config.snippets) {
            if (snippet.trigger.isNotBlank() && working.contains(snippet.trigger, ignoreCase = true)) {
                working = working.replace(Regex(Pattern.quote(snippet.trigger), RegexOption.IGNORE_CASE), snippet.expansion)
            }
        }

        // 4. Normalize brand terms & personal dictionary
        for ((needle, replacement) in BRAND_NORMALIZATION) {
            working = working.replace(Regex("""\b${Regex.escape(needle)}\b""", RegexOption.IGNORE_CASE), replacement)
        }
        for (entry in config.dictionary) {
            if (entry.term.isNotBlank()) {
                working = working.replace(Regex("""\b${Regex.escape(entry.term)}\b""", RegexOption.IGNORE_CASE), entry.term)
                if (entry.phonetic.isNotBlank()) {
                    entry.phonetic.split(",").map { it.trim() }.filter { it.isNotEmpty() }.forEach { alias ->
                        working = working.replace(Regex("""\b${Regex.escape(alias)}\b""", RegexOption.IGNORE_CASE), entry.term)
                    }
                }
            }
        }

        // 5. Dev mode formatting helpers
        if (tone == "dev" || appInfo.category == "dev") {
            working = working.replace(Regex("""\bat\s+([a-zA-Z0-9_-]+)\s+dot\s+([a-zA-Z0-9]+)\b""", RegexOption.IGNORE_CASE)) {
                "@${it.groupValues[1]}.${it.groupValues[2]}"
            }
        }

        // 6. Capitalization & ending punctuation
        working = working.replace(Regex("""\s+([,.!?;:])"""), "$1").trim()
        if (working.isNotEmpty()) {
            working = working.replaceFirstChar { if (it.isLowerCase()) it.titlecase(Locale.getDefault()) else it.toString() }
            if (tone != "casual" && !working.endsWith(".") && !working.endsWith("!") && !working.endsWith("?") && !working.endsWith(":")) {
                working += "."
            }
        }

        val words = working.split(Regex("""\s+""")).filter { it.isNotBlank() }
        val wpm = ((words.size / durationSec.coerceAtLeast(1f)) * 60f).toInt().coerceIn(30, 320)

        return PolishResult(
            raw = raw,
            polished = working,
            removedFillersCount = removedFillers,
            rephrasesFixedCount = rephrasesFixed,
            wordCount = words.size,
            wpm = wpm,
            tone = tone,
            appId = appInfo.appId,
            appName = appInfo.appName,
            category = appInfo.category
        )
    }

    fun polishWithOptionalGemini(
        rawSpeech: String,
        config: VoxFlowConfig,
        packageName: String,
        durationSec: Float
    ): PolishResult {
        val offline = polishOffline(rawSpeech, config, packageName, durationSec)
        val apiKey = config.geminiApiKey.trim()
        if (!config.useGemini || apiKey.isEmpty() || offline.raw.isEmpty()) {
            return offline
        }

        return try {
            val model = config.geminiModel.ifBlank { "gemini-2.5-flash" }
            val encodedModel = URLEncoder.encode(model, "UTF-8")
            val encodedKey = URLEncoder.encode(apiKey, "UTF-8")
            val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$encodedModel:generateContent?key=$encodedKey")

            val dictHint = config.dictionary.joinToString("; ") { d ->
                if (d.phonetic.isNotBlank()) "${d.term} (${d.phonetic})" else d.term
            }
            val snippetHint = config.snippets.joinToString("; ") { "\"${it.trigger}\" -> \"${it.expansion}\"" }

            val prompt = buildString {
                appendLine("You are VoxFlow, an effortless voice dictation formatter.")
                appendLine("Clean the raw speech transcript:")
                appendLine("1. Remove fillers (um, uh, erm, like, matlab, you know) and stutters.")
                appendLine("2. Resolve mid-sentence corrections (wait no, I mean, actually make that) to the final intent.")
                appendLine("3. Auto-punctuate cleanly while preserving English/Hindi/Hinglish naturally.")
                appendLine("4. Target app: ${offline.appName} (${offline.category}), tone: ${offline.tone}.")
                if (dictHint.isNotBlank()) appendLine("Dictionary terms: $dictHint")
                if (snippetHint.isNotBlank()) appendLine("Snippets: $snippetHint")
                appendLine("Return ONLY the polished text without quotes or markdown fences.")
                appendLine()
                appendLine("Raw speech:")
                append(offline.raw)
            }

            val bodyJson = JSONObject().apply {
                put("contents", JSONArray().apply {
                    put(JSONObject().apply {
                        put("parts", JSONArray().apply {
                            put(JSONObject().put("text", prompt))
                        })
                    })
                })
                put("generationConfig", JSONObject().apply {
                    put("temperature", 0.15)
                    put("maxOutputTokens", 512)
                })
            }

            val conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 4500
                readTimeout = 5500
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(bodyJson.toString())
            }

            if (conn.responseCode in 200..299) {
                val respStr = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                conn.disconnect()
                val respJson = JSONObject(respStr)
                val candidates = respJson.optJSONArray("candidates")
                val text = candidates?.optJSONObject(0)
                    ?.optJSONObject("content")
                    ?.optJSONArray("parts")
                    ?.optJSONObject(0)
                    ?.optString("text", "")
                    ?.trim()
                    ?.removeSurrounding("\"")
                    ?.trim()
                if (!text.isNullOrBlank()) {
                    val wc = text.split(Regex("""\s+""")).filter { it.isNotBlank() }.size
                    return offline.copy(polished = text, wordCount = wc)
                }
            } else {
                conn.disconnect()
            }
            offline
        } catch (_: Exception) {
            offline
        }
    }
}
