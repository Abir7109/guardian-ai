package com.example.guard

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

class GuardAccessibilityService : AccessibilityService() {
    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + GuardCoroutines.logHandler(TAG),
    )
    private val mainHandler = Handler(Looper.getMainLooper())
    private val runtimeStore by lazy { GuardRuntimeStore(this) }
    private var lastReassertAt = 0L
    private var lastPinningConfirmAt = 0L
    private var lastDismissAt = 0L
    private var lastDismissLogAt = 0L
    private var lastContentEventAt = 0L
    private var lastAnyPackagePowerCheckAt = 0L
    private var lastPowerKeyLogAt = 0L
    private var watchdogRunning = false
    private var stateCollectorStarted = false
    private val notificationEvents = ConcurrentHashMap<String, Long>()

    // A plain short power press must keep its normal behavior (lock or wake the
    // screen). The fake-shutdown decoy is gated inside GuardFakeShutdown.show to
    // the emergency PIN screen only.
    private val powerWatchdog = object : Runnable {
        override fun run() {
            try {
                if (!GuardVolumeShield.isPowerGuardActive(this@GuardAccessibilityService)) {
                    watchdogRunning = false
                    return
                }
                if (isPowerMenuVisible()) {
                    dismissPowerMenuNow()
                }
            } catch (e: Exception) {
                Log.w(TAG, "Power menu watchdog failed", e)
            }
            mainHandler.postDelayed(this, watchdogIntervalMs())
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        configureService()
        logPowerShieldConnected()
        if (runtimeStore.isLockdownActive && !GuardFakeShutdown.isShowing) {
            mainHandler.postDelayed(
                { GuardEmergencyLauncher.bringToFront(this@GuardAccessibilityService) },
                ALARM_RESTORE_DELAY_MS,
            )
        }
        if (stateCollectorStarted) return
        stateCollectorStarted = true
        scope.launch {
            GuardController.state.collect { state ->
                if (state.armed ||
                    state.lockdownActive ||
                    state.sirenActive ||
                    state.alarmActive ||
                    runtimeStore.isLockdownActive ||
                    runtimeStore.isAlarmActive
                ) {
                    startWatchdog()
                } else {
                    stopWatchdog()
                }
            }
        }
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        try {
            handleAccessibilityEvent(event)
        } catch (e: Exception) {
            Log.w(TAG, "Accessibility event ignored after an unexpected failure", e)
        }
    }

    private fun handleAccessibilityEvent(event: AccessibilityEvent) {
        val packageName = event.packageName?.toString() ?: return
        val className = event.className?.toString().orEmpty()
        if (event.eventType == AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED) {
            handleNotificationEvent(event, packageName)
            return
        }
        val now = System.currentTimeMillis()
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED) {
            if (now - lastContentEventAt < CONTENT_EVENT_THROTTLE_MS) return
            lastContentEventAt = now
        }

        val alarmActive = runtimeStore.isAlarmActive ||
            runtimeStore.isLockdownActive ||
            GuardController.value.alarmActive ||
            GuardController.value.sirenActive
        val shadeActive = activeWindowIsNotificationShade()
        val potentialPowerMenu = GuardPowerMenuDetector.isPotentialPowerMenuPackage(packageName)
        val eventText = if (potentialPowerMenu) {
            buildString {
                event.text?.joinToString(" ")?.let { append(it) }
                event.contentDescription?.let {
                    if (isNotEmpty()) append(' ')
                    append(it)
                }
            }
        } else {
            ""
        }

        if (runtimeStore.isLockdownActive) {
            autoConfirmScreenPinning()
            startWatchdog()
        }

        if (!shadeActive &&
            potentialPowerMenu &&
            GuardPowerMenuDetector.looksLikePowerMenu(packageName, className, eventText)
        ) {
            handlePowerMenuDetected(packageName, className)
            return
        }

        if (
            !shadeActive &&
            potentialPowerMenu &&
            GuardPowerMenuDetector.isSystemUiLikePackage(packageName) &&
            (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
                event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED)
        ) {
            val rootText = readActiveWindowText()
            if (rootText.isNotBlank() &&
                GuardPowerMenuDetector.looksLikePowerMenu(packageName, className, rootText)
            ) {
                handlePowerMenuDetected(packageName, className)
                return
            }
        }

        if (!shadeActive && alarmActive && event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            if (packageName != applicationContext.packageName &&
                GuardPowerMenuDetector.looksLikePowerWindowClass(className)
            ) {
                handlePowerMenuDetected(packageName, className)
                return
            }
            if (!potentialPowerMenu &&
                packageName != applicationContext.packageName &&
                !GuardPowerMenuDetector.isSafeWindowPackage(packageName) &&
                now - lastAnyPackagePowerCheckAt >= ANY_PACKAGE_POWER_CHECK_MS
            ) {
                lastAnyPackagePowerCheckAt = now
                val rootText = readActiveWindowText()
                if (GuardPowerMenuDetector.looksLikePowerText(rootText)) {
                    handlePowerMenuDetected(packageName, className)
                    return
                }
            }
        }

        if (!shadeActive &&
            alarmActive &&
            event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED &&
            GuardPowerMenuDetector.isProbablePowerWindow(packageName, className)
        ) {
            handlePowerMenuDetected(packageName, className)
            return
        }

        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
            event.eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED
        ) {
            maybeReassertAlarm(packageName)
        }
    }

    override fun onKeyEvent(event: KeyEvent): Boolean {
        return try {
            val powerGuardActive = GuardVolumeShield.isPowerGuardActive(this)
            val shieldActive = GuardVolumeShield.isShieldActive(this)
            if (event.keyCode == KeyEvent.KEYCODE_POWER) {
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                    if (powerGuardActive) {
                        logPowerKeyIntercepted(shieldActive)
                        // GuardFakeShutdown.show only launches while the emergency
                        // PIN screen is active; other presses behave normally.
                        if (shieldActive) {
                            GuardFakeShutdown.show(this)
                        }
                    }
                    if (powerGuardActive && !shieldActive) {
                        mainHandler.postDelayed({
                            if (isPowerMenuVisible()) {
                                dismissPowerMenuNow()
                            }
                        }, POWER_KEY_MENU_CHECK_DELAY_MS)
                    }
                }
                if (shieldActive && event.action == KeyEvent.ACTION_DOWN) {
                    GuardVolumeShield.onConsumed(this, event.keyCode)
                    return true
                }
            }
            if (!GuardVolumeShield.shouldConsume(this, event.keyCode)) return false
            if (event.action == KeyEvent.ACTION_DOWN) {
                GuardVolumeShield.onConsumed(this, event.keyCode)
            }
            true
        } catch (e: Exception) {
            Log.w(TAG, "Key event handling failed", e)
            false
        }
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) instance = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        stopWatchdog()
        scope.cancel()
        super.onDestroy()
    }

    private fun configureService() {
        try {
            val info = serviceInfo ?: return
            info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or
                AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or
                AccessibilityEvent.TYPE_WINDOWS_CHANGED or
                AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED
            info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC
            info.flags = info.flags or
                AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS or
                AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
                AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
            info.notificationTimeout = 50L
            serviceInfo = info
        } catch (_: Exception) {
        }
    }

    private fun handleNotificationEvent(event: AccessibilityEvent, packageName: String) {
        if (GuardPermissions.isNotificationListenerEnabled(this)) return
        if (packageName !in GuardConstants.NOTIFICATION_TRIGGER_PACKAGES) return
        val text = buildString {
            event.text?.forEach { value ->
                val part = value?.toString()?.trim().orEmpty()
                if (part.isNotEmpty()) {
                    if (isNotEmpty()) append(' ')
                    append(part)
                }
            }
            event.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { description ->
                if (isNotEmpty()) append(' ')
                append(description)
            }
        }.replace(Regex("\\s+"), " ").trim()
        if (text.isBlank()) {
            GuardRemoteLogger.logDebug(
                this,
                "accessibility",
                "Notification event had no readable text for $packageName",
                mapOf("package" to packageName),
            )
            return
        }
        if (text.contains(GuardContactAlerter.ALERT_MARKER, ignoreCase = true)) return
        val now = System.currentTimeMillis()
        if (notificationEvents.size > 40) {
            notificationEvents.entries.removeAll { now - it.value > 60_000L }
        }
        val key = "$packageName:${text.hashCode()}"
        if (notificationEvents.putIfAbsent(key, now) != null) return

        GuardRemoteLogger.logDebug(
            this,
            "accessibility",
            "Notification captured through accessibility fallback",
            mapOf(
                "package" to packageName,
                "preview" to GuardRemoteLogger.preview(text),
                "notification_listener" to "false",
            ),
        )
        scope.launch {
            try {
                GuardTriggerManager.onNotificationKeyword(
                    context = this@GuardAccessibilityService,
                    text = text,
                    sender = "",
                    notificationContext = GuardNotificationContext(
                        packageName = packageName,
                        sender = "",
                        replyAction = null,
                    ),
                )
            } catch (error: Exception) {
                GuardRemoteLogger.logError(
                    this@GuardAccessibilityService,
                    "accessibility",
                    "Notification fallback trigger failed: ${error.javaClass.simpleName}",
                )
            }
        }
    }

    private fun handlePowerMenuDetected(packageName: String, className: String) {
        val alarmActive = runtimeStore.isAlarmActive ||
            runtimeStore.isLockdownActive ||
            GuardController.value.alarmActive ||
            GuardController.value.sirenActive
        val armed = alarmActive || GuardController.value.armed
        if (!armed) return
        if (activeWindowIsNotificationShade()) return

        dismissPowerMenuNow()
        val fakeShutdownShown = GuardFakeShutdown.show(this@GuardAccessibilityService)
        logPowerMenuDismissed(packageName, className, alarmActive, fakeShutdownShown)
    }

    private fun dismissPowerMenuNow() {
        val now = System.currentTimeMillis()
        if (now - lastDismissAt < DISMISS_DEBOUNCE_MS) return
        lastDismissAt = now

        sendCloseSystemDialogs()
        performGlobalAction(GLOBAL_ACTION_BACK)
        if (GuardVolumeShield.isShieldActive(this)) {
            performGlobalAction(GLOBAL_ACTION_HOME)
        }
        clickDismissNode()

        mainHandler.postDelayed({
            if (isPowerMenuVisible()) {
                sendCloseSystemDialogs()
                performGlobalAction(GLOBAL_ACTION_BACK)
                if (GuardVolumeShield.isShieldActive(this)) {
                    performGlobalAction(GLOBAL_ACTION_HOME)
                }
                clickDismissNode()
            }
        }, 140L)

        mainHandler.postDelayed({
            if (!isPowerMenuVisible()) return@postDelayed
            if (GuardVolumeShield.isShieldActive(this@GuardAccessibilityService)) {
                performGlobalAction(GLOBAL_ACTION_HOME)
                GuardEmergencyLauncher.bringToFront(this@GuardAccessibilityService)
            } else {
                sendCloseSystemDialogs()
                performGlobalAction(GLOBAL_ACTION_BACK)
            }
        }, 380L)

        mainHandler.postDelayed({
            if (!isPowerMenuVisible()) return@postDelayed
            sendCloseSystemDialogs()
            performGlobalAction(GLOBAL_ACTION_BACK)
            clickDismissNode()
            if (GuardVolumeShield.isShieldActive(this@GuardAccessibilityService)) {
                GuardEmergencyLauncher.bringToFront(this@GuardAccessibilityService)
            }
        }, 700L)
    }

    private fun sendCloseSystemDialogs() {
        try {
            sendBroadcast(Intent(Intent.ACTION_CLOSE_SYSTEM_DIALOGS))
        } catch (_: Exception) {
        }
    }

    private fun clickDismissNode() {
        val root = rootInActiveWindow ?: return
        GuardPowerMenuDetector.dismissLabels().forEach { label ->
            val nodes = try {
                root.findAccessibilityNodeInfosByText(label)
            } catch (_: Exception) {
                emptyList()
            }
            nodes.orEmpty().forEach { node ->
                val clickable = if (node.isClickable) {
                    node
                } else {
                    generateSequence(node.parent) { it.parent }
                        .firstOrNull { it.isClickable }
                }
                clickable?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            }
        }
    }

    private fun isPowerMenuVisible(): Boolean {
        return try {
            val windows = windows ?: return false
            for (window in windows) {
                val root = window.root ?: continue
                val pkg = root.packageName?.toString().orEmpty()
                if (pkg == applicationContext.packageName) continue
                if (isNotificationShadeWindow(window)) continue
                val title = window.title?.toString().orEmpty()
                if (GuardPowerMenuDetector.isLockScreenLike(title, root.className?.toString().orEmpty())) {
                    continue
                }
                if (GuardPowerMenuDetector.looksLikePowerTitle(title)) return true
                if (GuardPowerMenuDetector.looksLikePowerWindowClass(root.className?.toString().orEmpty())) {
                    return true
                }
                if (GuardPowerMenuDetector.looksLikePowerMenu(pkg, "", "", title)) return true
                if (!GuardPowerMenuDetector.isPotentialPowerMenuPackage(pkg)) continue
                if (GuardPowerMenuDetector.looksLikePowerMenu(pkg, "", collectText(root), title)) {
                    return true
                }
            }
            val activeWindow = windows.firstOrNull { it.isActive }
            if (activeWindow != null && isNotificationShadeWindow(activeWindow)) return false
            val activeRoot = rootInActiveWindow ?: return false
            val activePkg = activeRoot.packageName?.toString().orEmpty()
            val activeClass = activeRoot.className?.toString().orEmpty()
            if (GuardPowerMenuDetector.isLockScreenLike("", activeClass)) return false
            if (activePkg != applicationContext.packageName &&
                GuardPowerMenuDetector.looksLikePowerWindowClass(activeClass)
            ) {
                return true
            }
            if (GuardPowerMenuDetector.looksLikePowerMenu(activePkg, "", "")) return true
            if (!GuardPowerMenuDetector.isPotentialPowerMenuPackage(activePkg)) return false
            GuardPowerMenuDetector.looksLikePowerMenu(activePkg, "", collectText(activeRoot))
        } catch (_: Exception) {
            false
        }
    }

    private fun activeWindowIsNotificationShade(): Boolean {
        return try {
            val activeWindow = windows?.firstOrNull { it.isActive } ?: return false
            isNotificationShadeWindow(activeWindow)
        } catch (_: Exception) {
            false
        }
    }

    private fun isNotificationShadeWindow(window: AccessibilityWindowInfo): Boolean {
        return try {
            val root = window.root ?: return false
            GuardPowerMenuDetector.isNotificationShadeLike(
                window.title?.toString().orEmpty(),
                "${root.className?.toString().orEmpty()} ${root.viewIdResourceName.orEmpty()}",
            )
        } catch (_: Exception) {
            false
        }
    }

    private fun readActiveWindowText(): String {
        return try {
            rootInActiveWindow?.let { collectText(it) }.orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    private fun logPowerMenuDismissed(
        packageName: String,
        className: String,
        duringLockdown: Boolean,
        fakeShutdownShown: Boolean,
    ) {
        val now = System.currentTimeMillis()
        if (now - lastDismissLogAt < POWER_DISMISS_LOG_COOLDOWN_MS) return
        lastDismissLogAt = now

        val appContext = applicationContext
        GuardEventLogger.logAsync(
            appContext,
            GuardEventLogger.Types.POWER_MENU_DISMISSED,
            "Power menu dismissed immediately (${packageName.ifBlank { "system" }})",
        )
        GuardRemoteLogger.logInfo(
            appContext,
            "power",
            "Power menu dismissed",
            mapOf(
                "package" to packageName,
                "class" to className,
                "during_lockdown" to duringLockdown.toString(),
                "fake_shutdown" to fakeShutdownShown.toString(),
            ),
        )
        scope.launch {
            GuardTelemetryQueue(appContext).record(
                eventType = "power_menu_dismissed",
                severity = if (duringLockdown) "critical" else "warning",
                source = "power",
                note = "Power menu auto-dismissed" +
                    if (duringLockdown) " during active lockdown" else " after a power-menu attempt",
                metadata = mapOf(
                    "package" to packageName,
                    "class" to className,
                    "during_lockdown" to duringLockdown.toString(),
                    "fake_shutdown" to fakeShutdownShown.toString(),
                ),
            )
            GuardTelemetryWorker.enqueue(appContext)
        }
    }

    private fun logPowerShieldConnected() {
        val flags = serviceInfo?.flags ?: 0
        val keyFiltering =
            flags and AccessibilityServiceInfo.FLAG_REQUEST_FILTER_KEY_EVENTS != 0
        GuardRemoteLogger.logInfo(
            this,
            "power",
            "Accessibility power shield connected",
            mapOf(
                "key_filtering" to keyFiltering.toString(),
                "sdk" to Build.VERSION.SDK_INT.toString(),
            ),
        )
    }

    private fun logPowerKeyIntercepted(shieldActive: Boolean) {
        val now = System.currentTimeMillis()
        if (now - lastPowerKeyLogAt < POWER_KEY_LOG_COOLDOWN_MS) return
        lastPowerKeyLogAt = now
        GuardRemoteLogger.logInfo(
            this,
            "power",
            if (shieldActive) {
                "Power key intercepted during emergency"
            } else {
                "Power key observed while armed"
            },
            mapOf("shield_active" to shieldActive.toString()),
        )
    }

    private fun maybeReassertAlarm(packageName: String) {
        if (!runtimeStore.isLockdownActive) return
        if (GuardFakeShutdown.isShowing) return
        if (packageName == applicationContext.packageName) return
        if (packageName.contains("inputmethod") || packageName.contains("keyboard")) return
        if (GuardPowerMenuDetector.isSystemUiLikePackage(packageName)) return
        val now = System.currentTimeMillis()
        if (now - lastReassertAt < REASSERT_COOLDOWN_MS) return
        lastReassertAt = now
        GuardEmergencyLauncher.bringToFront(this)
    }

    private fun autoConfirmScreenPinning() {
        val root = rootInActiveWindow ?: return
        val rootPackage = root.packageName?.toString().orEmpty()
        if (rootPackage == applicationContext.packageName) return
        val screenText = collectText(root).lowercase()
        val isPinningPrompt = screenText.contains("screen pinning") ||
            screenText.contains("pin this screen") ||
            screenText.contains("app pinning") ||
            screenText.contains("স্ক্রিন পিন") ||
            screenText.contains("পিন করুন")
        if (!isPinningPrompt) return
        val now = System.currentTimeMillis()
        if (now - lastPinningConfirmAt < PIN_CONFIRM_COOLDOWN_MS) return
        val labels = listOf("Pin", "Start", "Got it", "Allow", "OK", "শুরু করুন", "বুঝেছি")
        var clicked = false
        labels.forEach { label ->
            root.findAccessibilityNodeInfosByText(label).orEmpty().forEach { node ->
                if (node.isClickable) {
                    clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK) || clicked
                } else {
                    var parent = node.parent
                    while (parent != null && !parent.isClickable) {
                        parent = parent.parent
                    }
                    clicked = (parent?.performAction(AccessibilityNodeInfo.ACTION_CLICK) ?: false) || clicked
                }
            }
        }
        if (clicked) {
            lastPinningConfirmAt = now
        }
    }

    private fun collectText(node: AccessibilityNodeInfo): String {
        val builder = StringBuilder()
        appendText(node, builder, 0)
        return builder.toString()
    }

    private fun appendText(node: AccessibilityNodeInfo, builder: StringBuilder, depth: Int) {
        if (depth > MAX_TEXT_DEPTH) return
        node.text?.let { builder.append(it).append(' ') }
        node.contentDescription?.let { builder.append(it).append(' ') }
        for (index in 0 until node.childCount) {
            node.getChild(index)?.let { appendText(it, builder, depth + 1) }
        }
    }

    private fun watchdogIntervalMs(): Long =
        if (GuardVolumeShield.isShieldActive(this)) {
            POWER_WATCHDOG_INTERVAL_MS
        } else {
            POWER_WATCHDOG_ARMED_INTERVAL_MS
        }

    private fun startWatchdog() {
        if (watchdogRunning) return
        watchdogRunning = true
        mainHandler.post(powerWatchdog)
    }

    private fun stopWatchdog() {
        watchdogRunning = false
        mainHandler.removeCallbacks(powerWatchdog)
    }

    companion object {
        private const val TAG = "GuardAccessibility"
        private const val POWER_DISMISS_LOG_COOLDOWN_MS = 5_000L
        private const val REASSERT_COOLDOWN_MS = 5_000L
        private const val PIN_CONFIRM_COOLDOWN_MS = 2_000L
        private const val POWER_WATCHDOG_INTERVAL_MS = 100L
        private const val POWER_WATCHDOG_ARMED_INTERVAL_MS = 500L
        private const val POWER_KEY_MENU_CHECK_DELAY_MS = 60L
        private const val DISMISS_DEBOUNCE_MS = 250L
        private const val CONTENT_EVENT_THROTTLE_MS = 80L
        private const val ANY_PACKAGE_POWER_CHECK_MS = 300L
        private const val POWER_KEY_LOG_COOLDOWN_MS = 3_000L
        private const val ALARM_RESTORE_DELAY_MS = 300L
        private const val MAX_TEXT_DEPTH = 8

        @Volatile
        private var instance: GuardAccessibilityService? = null

        fun lockScreen(): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return false
            val service = instance ?: return false
            return runCatching {
                service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN)
            }.getOrDefault(false)
        }
    }
}
