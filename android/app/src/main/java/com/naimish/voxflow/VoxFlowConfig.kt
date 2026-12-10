package com.naimish.voxflow

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class DictionaryEntry(
    val term: String,
    val phonetic: String = ""
)

data class SnippetEntry(
    val trigger: String,
    val expansion: String
)

data class PendingOverlayTranscript(
    val rawText: String,
    val polished: String,
    val removedFillersCount: Int,
    val rephrasesFixedCount: Int,
    val wordCount: Int,
    val wpm: Int,
    val tone: String,
    val appId: String,
    val appName: String,
    val category: String,
    val packageName: String,
    val alreadyInjected: Boolean,
    val createdAt: Long
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("rawText", rawText)
        put("polished", polished)
        put("removedFillersCount", removedFillersCount)
        put("rephrasesFixedCount", rephrasesFixedCount)
        put("wordCount", wordCount)
        put("wpm", wpm)
        put("tone", tone)
        put("appId", appId)
        put("appName", appName)
        put("category", category)
        put("packageName", packageName)
        put("alreadyInjected", alreadyInjected)
        put("createdAt", createdAt)
    }

    companion object {
        fun fromJson(obj: JSONObject): PendingOverlayTranscript = PendingOverlayTranscript(
            rawText = obj.optString("rawText", ""),
            polished = obj.optString("polished", ""),
            removedFillersCount = obj.optInt("removedFillersCount", 0),
            rephrasesFixedCount = obj.optInt("rephrasesFixedCount", 0),
            wordCount = obj.optInt("wordCount", 0),
            wpm = obj.optInt("wpm", 140),
            tone = obj.optString("tone", "neutral"),
            appId = obj.optString("appId", "android-overlay"),
            appName = obj.optString("appName", "Android Overlay"),
            category = obj.optString("category", "other"),
            packageName = obj.optString("packageName", ""),
            alreadyInjected = obj.optBoolean("alreadyInjected", true),
            createdAt = obj.optLong("createdAt", System.currentTimeMillis())
        )
    }
}

data class VoxFlowConfig(
    val enabled: Boolean = true,
    val size: Float = 0.85f,
    val whisperMode: Boolean = false,
    val shrinkIdle: Boolean = true,
    val shrinkDot: Boolean = false,
    val shrinkSearch: Boolean = true,
    val interactionMode: String = "both",
    val haptics: Boolean = true,
    val autoCopy: Boolean = true,
    val xEdge: String = "right",
    val yRatio: Float = 0.72f,
    val lang: String = "en-US",
    val theme: String = "light",
    val activeContextPill: String = "clean",
    val zeroDataRetention: Boolean = false,
    val useGemini: Boolean = false,
    val geminiApiKey: String = "",
    val geminiModel: String = "gemini-2.5-flash",
    val styles: Map<String, String> = emptyMap(),
    val dictionary: List<DictionaryEntry> = emptyList(),
    val snippets: List<SnippetEntry> = emptyList()
) {
    companion object {
        private const val PREFS_NAME = "voxflow_native_prefs"
        private const val KEY_CONFIG_JSON = "config_json"
        private const val KEY_OVERLAY_ACTIVE = "overlay_active"
        private const val KEY_PENDING_TRANSCRIPTS = "pending_transcripts"

        fun resolveRecognitionLang(code: String?): String {
            if (code.isNullOrBlank() || code == "hi-Latn") return "en-IN"
            return code
        }

        fun load(context: Context): VoxFlowConfig {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_CONFIG_JSON, null) ?: return VoxFlowConfig()
            return fromJsonString(raw)
        }

        fun saveFromJson(context: Context, jsonStr: String): VoxFlowConfig {
            val current = load(context)
            val merged = mergeJson(current, jsonStr)
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_CONFIG_JSON, merged.toJson().toString()).apply()
            return merged
        }

        fun save(context: Context, config: VoxFlowConfig) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            prefs.edit().putString(KEY_CONFIG_JSON, config.toJson().toString()).apply()
        }

        fun setOverlayActive(context: Context, active: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().putBoolean(KEY_OVERLAY_ACTIVE, active).apply()
        }

        fun isOverlayActive(context: Context): Boolean =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_OVERLAY_ACTIVE, false)

        fun enqueuePendingTranscript(context: Context, item: PendingOverlayTranscript) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_PENDING_TRANSCRIPTS, "[]") ?: "[]"
            val arr = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
            arr.put(item.toJson())
            val trimmed = JSONArray()
            val start = (arr.length() - 30).coerceAtLeast(0)
            for (i in start until arr.length()) {
                trimmed.put(arr.getJSONObject(i))
            }
            prefs.edit().putString(KEY_PENDING_TRANSCRIPTS, trimmed.toString()).apply()
        }

        fun drainPendingTranscripts(context: Context): List<PendingOverlayTranscript> {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val raw = prefs.getString(KEY_PENDING_TRANSCRIPTS, null) ?: return emptyList()
            prefs.edit().remove(KEY_PENDING_TRANSCRIPTS).apply()
            val list = mutableListOf<PendingOverlayTranscript>()
            try {
                val arr = JSONArray(raw)
                for (i in 0 until arr.length()) {
                    list.add(PendingOverlayTranscript.fromJson(arr.getJSONObject(i)))
                }
            } catch (_: Exception) {
                // Ignore malformed queue entries
            }
            return list
        }

        private fun fromJsonString(raw: String): VoxFlowConfig {
            return try {
                mergeJson(VoxFlowConfig(), raw)
            } catch (_: Exception) {
                VoxFlowConfig()
            }
        }

        private fun mergeJson(base: VoxFlowConfig, jsonStr: String): VoxFlowConfig {
            val obj = try { JSONObject(jsonStr) } catch (_: Exception) { return base }
            val aiObj = obj.optJSONObject("ai")

            val stylesMap = base.styles.toMutableMap()
            obj.optJSONObject("styles")?.let { st ->
                val keys = st.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    stylesMap[k] = st.optString(k, "neutral")
                }
            }

            val dictList = if (obj.has("dictionary")) {
                val arr = obj.optJSONArray("dictionary")
                buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val item = arr.optJSONObject(i) ?: continue
                            val term = item.optString("term", "").trim()
                            if (term.isNotEmpty()) {
                                add(DictionaryEntry(term, item.optString("phonetic", "")))
                            }
                        }
                    }
                }
            } else base.dictionary

            val snippetList = if (obj.has("snippets")) {
                val arr = obj.optJSONArray("snippets")
                buildList {
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val item = arr.optJSONObject(i) ?: continue
                            val trigger = item.optString("trigger", "").trim()
                            val expansion = item.optString("expansion", "")
                            if (trigger.isNotEmpty()) {
                                add(SnippetEntry(trigger, expansion))
                            }
                        }
                    }
                }
            } else base.snippets

            return base.copy(
                enabled = obj.optBoolean("enabled", base.enabled),
                size = obj.optDouble("size", base.size.toDouble()).toFloat().coerceIn(0.65f, 1.25f),
                whisperMode = obj.optBoolean("whisperMode", base.whisperMode),
                shrinkIdle = obj.optBoolean("shrinkIdle", base.shrinkIdle),
                shrinkDot = obj.optBoolean("shrinkDot", base.shrinkDot),
                shrinkSearch = obj.optBoolean("shrinkSearch", base.shrinkSearch),
                interactionMode = obj.optString("interactionMode", base.interactionMode),
                haptics = obj.optBoolean("haptics", base.haptics),
                autoCopy = obj.optBoolean("autoCopy", base.autoCopy),
                xEdge = obj.optString("xEdge", base.xEdge),
                yRatio = obj.optDouble("yRatio", base.yRatio.toDouble()).toFloat().coerceIn(0.1f, 0.88f),
                lang = obj.optString("lang", base.lang),
                theme = obj.optString("theme", base.theme),
                activeContextPill = obj.optString("activeContextPill", base.activeContextPill),
                zeroDataRetention = obj.optBoolean("zeroDataRetention", base.zeroDataRetention),
                useGemini = aiObj?.optBoolean("useGemini", base.useGemini) ?: base.useGemini,
                geminiApiKey = aiObj?.optString("geminiApiKey", base.geminiApiKey) ?: base.geminiApiKey,
                geminiModel = aiObj?.optString("geminiModel", base.geminiModel) ?: base.geminiModel,
                styles = stylesMap,
                dictionary = dictList,
                snippets = snippetList
            )
        }
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("enabled", enabled)
        put("size", size.toDouble())
        put("whisperMode", whisperMode)
        put("shrinkIdle", shrinkIdle)
        put("shrinkDot", shrinkDot)
        put("shrinkSearch", shrinkSearch)
        put("interactionMode", interactionMode)
        put("haptics", haptics)
        put("autoCopy", autoCopy)
        put("xEdge", xEdge)
        put("yRatio", yRatio.toDouble())
        put("lang", lang)
        put("theme", theme)
        put("activeContextPill", activeContextPill)
        put("zeroDataRetention", zeroDataRetention)
        put("ai", JSONObject().apply {
            put("useGemini", useGemini)
            put("geminiApiKey", geminiApiKey)
            put("geminiModel", geminiModel)
        })
        put("styles", JSONObject(styles))
        put("dictionary", JSONArray().apply {
            dictionary.forEach { d ->
                put(JSONObject().apply {
                    put("term", d.term)
                    put("phonetic", d.phonetic)
                })
            }
        })
        put("snippets", JSONArray().apply {
            snippets.forEach { s ->
                put(JSONObject().apply {
                    put("trigger", s.trigger)
                    put("expansion", s.expansion)
                })
            }
        })
    }
}
