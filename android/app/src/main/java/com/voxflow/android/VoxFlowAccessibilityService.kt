package com.voxflow.android

import android.accessibilityservice.AccessibilityService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.TextUtils
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import java.lang.ref.WeakReference

data class InjectionResult(
    val ok: Boolean,
    val method: String,
    val error: String? = null
)

class VoxFlowAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: VoxFlowAccessibilityService? = null
            private set

        @Volatile
        var activePackageName: String = ""
            private set

        @Volatile
        var isFocusedSearchField: Boolean = false
            private set

        @Volatile
        var onSearchFieldChanged: ((Boolean) -> Unit)? = null

        fun isServiceEnabled(context: Context): Boolean {
            if (instance != null) return true
            val enabledServices = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
            ) ?: return false
            val expected = ComponentName(context, VoxFlowAccessibilityService::class.java).flattenToString()
            val splitter = TextUtils.SimpleStringSplitter(':')
            splitter.setString(enabledServices)
            while (splitter.hasNext()) {
                if (splitter.next().equals(expected, ignoreCase = true)) {
                    return true
                }
            }
            return false
        }

        fun copyToClipboard(context: Context, text: String): Boolean {
            return try {
                val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("VoxFlow Dictation", text))
                true
            } catch (_: Exception) {
                false
            }
        }

        fun injectText(
            context: Context,
            text: String,
            replaceSelection: Boolean = false,
            autoCopy: Boolean = true
        ): InjectionResult {
            val clean = text.trim()
            if (clean.isEmpty()) {
                return InjectionResult(false, "none", "Empty text")
            }

            val service = instance
            if (service == null) {
                val copied = copyToClipboard(context, clean)
                return InjectionResult(
                    ok = copied,
                    method = if (copied) "clipboard" else "none",
                    error = "VoxFlow Accessibility Service not enabled"
                )
            }

            val injected = service.performDirectInjection(clean, replaceSelection)
            if (injected) {
                if (autoCopy) copyToClipboard(context, clean)
                return InjectionResult(true, "accessibility")
            }

            val copied = copyToClipboard(context, clean)
            return InjectionResult(
                ok = copied,
                method = if (copied) "clipboard" else "none",
                error = "No editable text field focused — copied to clipboard"
            )
        }
    }

    private var lastEditableNodeRef: WeakReference<AccessibilityNodeInfo>? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
    }

    override fun onUnbind(intent: android.content.Intent?): Boolean {
        if (instance === this) instance = null
        isFocusedSearchField = false
        onSearchFieldChanged?.invoke(false)
        VoxFlowBridgeEvents.notifyPermissionSnapshot(this)
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onInterrupt() {}

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        val pkg = event.packageName?.toString().orEmpty()
        if (pkg.isNotEmpty() && pkg != packageName) {
            activePackageName = pkg
        }

        val source = event.source
        if (source != null) {
            if (source.isEditable && (source.isFocused || event.eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED)) {
                lastEditableNodeRef = WeakReference(source)
                updateSearchFieldState(detectSearchField(source))
            } else if (event.eventType == AccessibilityEvent.TYPE_VIEW_FOCUSED) {
                updateSearchFieldState(detectSearchField(source))
            }
        } else if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            val focused = findFocusedEditableNode()
            updateSearchFieldState(focused != null && detectSearchField(focused))
        }
    }

    private fun updateSearchFieldState(isSearch: Boolean) {
        if (isFocusedSearchField != isSearch) {
            isFocusedSearchField = isSearch
            onSearchFieldChanged?.invoke(isSearch)
        }
    }

    private fun detectSearchField(node: AccessibilityNodeInfo): Boolean {
        val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            node.hintText?.toString().orEmpty()
        } else ""
        val viewId = node.viewIdResourceName.orEmpty()
        val combined = "$hint $viewId".lowercase()
        val hasSearchIme = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            node.imeActionId == EditorInfo.IME_ACTION_SEARCH
        } else false
        return hasSearchIme ||
            combined.contains("search") ||
            combined.contains("query") ||
            combined.contains("url_bar") ||
            combined.contains("filter")
    }

    private fun findFocusedEditableNode(): AccessibilityNodeInfo? {
        rootInActiveWindow?.let { root ->
            root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { focused ->
                if (focused.isEditable) return focused
            }
            findEditableRecursive(root)?.let { return it }
        }

        for (win in windows) {
            val root = win.root ?: continue
            if (root.packageName?.toString() == packageName) continue
            root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { focused ->
                if (focused.isEditable) return focused
            }
            findEditableRecursive(root)?.let { return it }
        }

        val cached = lastEditableNodeRef?.get()
        if (cached != null && cached.refresh() && cached.isEditable) {
            return cached
        }
        return null
    }

    private fun findEditableRecursive(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable && node.isFocused) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val match = findEditableRecursive(child)
            if (match != null) return match
        }
        return null
    }

    private fun performDirectInjection(text: String, replaceSelection: Boolean): Boolean {
        val node = findFocusedEditableNode() ?: return false
        if (node.packageName?.toString() == packageName) {
            return false
        }

        val showingHint = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && node.isShowingHintText
        val existingText = if (showingHint) "" else (node.text?.toString() ?: "")

        val selStartRaw = node.textSelectionStart
        val selEndRaw = node.textSelectionEnd
        val selStart = if (selStartRaw >= 0 && selStartRaw <= existingText.length) selStartRaw else existingText.length
        val selEnd = if (selEndRaw >= 0 && selEndRaw <= existingText.length) selEndRaw else existingText.length
        val start = minOf(selStart, selEnd)
        val end = maxOf(selStart, selEnd)

        val nextFullText: String
        val nextCursorPos: Int

        if (replaceSelection && existingText.isNotEmpty() && start == 0 && end == existingText.length) {
            nextFullText = text
            nextCursorPos = text.length
        } else {
            val before = existingText.substring(0, start)
            val after = existingText.substring(end)
            val needsLeadingSpace = before.isNotEmpty() && !before.last().isWhitespace()
            val needsTrailingSpace = after.isNotEmpty() && !after.first().isWhitespace()
            val insertion = buildString {
                if (needsLeadingSpace) append(' ')
                append(text)
                if (needsTrailingSpace) append(' ')
            }
            nextFullText = before + insertion + after
            nextCursorPos = before.length + (if (needsLeadingSpace) 1 else 0) + text.length
        }

        // 1. Primary path: ACTION_SET_TEXT
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, nextFullText)
        }
        val setOk = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        if (setOk) {
            val selArgs = Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, nextCursorPos)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, nextCursorPos)
            }
            node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selArgs)
            return true
        }

        // 2. Fallback path: ACTION_PASTE (for WebViews, Chrome omnibox, Compose inputs)
        val spacedForPaste = if (existingText.isNotEmpty() && !existingText.substring(0, start).endsWith(" ")) {
            " $text"
        } else {
            text
        }
        if (copyToClipboard(this, spacedForPaste)) {
            if (node.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                return true
            }
        }
        return false
    }
}
