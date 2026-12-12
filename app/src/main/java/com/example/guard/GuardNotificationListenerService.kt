package com.example.guard

import android.app.Notification
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap

class GuardNotificationListenerService : NotificationListenerService() {
    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + GuardCoroutines.logHandler(TAG),
    )
    private val handler = Handler(Looper.getMainLooper())
    private val recentlyHandled = ConcurrentHashMap<String, Long>()

    @Volatile
    private var rebindScheduled = false

    @Volatile
    private var connected = false

    override fun onCreate() {
        super.onCreate()
        instance = this
        GuardRemoteLogger.logInfo(
            this,
            "notification",
            "Notification listener service created",
            mapOf("listener" to GuardPermissions.isNotificationListenerEnabled(this).toString()),
        )
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        connected = true
        GuardRemoteLogger.logInfo(
            this,
            "notification",
            "Notification listener connected",
            mapOf("android_version" to Build.VERSION.RELEASE.orEmpty()),
        )
    }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        connected = false
        GuardRemoteLogger.logWarn(
            this,
            "notification",
            "Notification listener disconnected; requesting rebind",
        )
        if (rebindScheduled) return
        rebindScheduled = true
        handler.postDelayed(
            {
                rebindScheduled = false
                if (!GuardPermissions.isNotificationListenerEnabled(this)) return@postDelayed
                try {
                    requestRebind(
                        ComponentName(this, GuardNotificationListenerService::class.java),
                    )
                    GuardRemoteLogger.logInfo(
                        this,
                        "notification",
                        "Notification listener rebind requested",
                    )
                } catch (error: Exception) {
                    GuardRemoteLogger.logError(
                        this,
                        "notification",
                        "Notification listener rebind failed: ${error.javaClass.simpleName}",
                    )
                }
            },
            REBIND_DELAY_MS,
        )
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        try {
            handleNotificationPosted(sbn)
        } catch (error: Exception) {
            GuardRemoteLogger.logError(
                this,
                "notification",
                "Notification parse failed: ${error.javaClass.simpleName}: ${error.message}",
                mapOf("package" to (sbn?.packageName ?: "unknown")),
            )
        }
    }

    private fun handleNotificationPosted(sbn: StatusBarNotification?) {
        val notification = sbn?.notification ?: return
        if (sbn.packageName !in GuardConstants.NOTIFICATION_TRIGGER_PACKAGES) return
        val isSummary = notification.flags and Notification.FLAG_GROUP_SUMMARY != 0
        val text = extractText(notification)
        val sender = extractSender(notification)
        if (text.isBlank()) {
            GuardRemoteLogger.logDebug(
                this,
                "notification",
                "Notification from ${sbn.packageName} had no readable text",
                mapOf(
                    "package" to sbn.packageName,
                    "summary" to isSummary.toString(),
                    "actions" to (notification.actions?.size ?: 0).toString(),
                ),
            )
            return
        }

        GuardRemoteLogger.logDebug(
            this,
            "notification",
            "Chat notification received from ${sbn.packageName}",
            mapOf(
                "package" to sbn.packageName,
                "summary" to isSummary.toString(),
                "sender" to maskSender(sender),
                "preview" to GuardRemoteLogger.preview(text),
                "actions" to (notification.actions?.size ?: 0).toString(),
            ),
        )

        if (text.contains(GuardContactAlerter.ALERT_MARKER, ignoreCase = true)) {
            GuardRemoteLogger.logDebug(
                this,
                "notification",
                "Ignoring Guardian's own outgoing alert",
                mapOf("package" to sbn.packageName),
            )
            return
        }

        val dedupKey = "${sbn.packageName}:${sbn.id}:${sbn.postTime}:${text.hashCode()}"
        val now = System.currentTimeMillis()
        prune(now)
        if (recentlyHandled.putIfAbsent(dedupKey, now) != null) return

        val replyAction = resolveReplyAction(notification, sbn.key, sbn.packageName)
        val context = GuardNotificationContext(
            packageName = sbn.packageName,
            sender = sender,
            replyAction = replyAction,
            notificationKey = sbn.key,
        )
        GuardRemoteLogger.logDebug(
            this,
            "notification",
            "Reply action detection for ${sbn.packageName}",
            mapOf(
                "reply_action" to (replyAction != null).toString(),
                "actions" to (notification.actions?.size ?: 0).toString(),
                "messaging_style" to
                    (NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification) != null)
                        .toString(),
            ),
        )
        GuardNotificationReplyStore.remember(context)
        scope.launch {
            val triggered = try {
                GuardTriggerManager.onNotificationKeyword(
                    context = this@GuardNotificationListenerService,
                    text = text,
                    sender = sender,
                    notificationContext = context,
                )
            } catch (error: Exception) {
                GuardRemoteLogger.logError(
                    this@GuardNotificationListenerService,
                    "notification",
                    "Keyword evaluation failed: ${error.javaClass.simpleName}: ${error.message}",
                )
                false
            }
            if (!triggered && GuardNotificationReplyStore.get() == context) {
                GuardNotificationReplyStore.clear()
            }
        }
    }

    override fun onDestroy() {
        connected = false
        if (instance === this) instance = null
        handler.removeCallbacksAndMessages(null)
        GuardRemoteLogger.logWarn(this, "notification", "Notification listener service destroyed")
        scope.cancel()
        super.onDestroy()
    }

    private fun resolveReplyAction(
        notification: Notification,
        notificationKey: String?,
        packageName: String,
    ): GuardReplyAction? {
        GuardNotificationReplier.extractReplyAction(notification)?.let { return it }
        val active = runCatching { activeNotifications }.getOrNull().orEmpty()
        active.firstOrNull { it.key == notificationKey }?.let { sbn ->
            GuardNotificationReplier.extractReplyAction(sbn.notification)?.let { return it }
        }
        active.asSequence()
            .filter {
                it.packageName == packageName &&
                    it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0
            }
            .sortedByDescending { it.postTime }
            .forEach { sbn ->
                GuardNotificationReplier.extractReplyAction(sbn.notification)?.let { return it }
            }
        return null
    }

    private fun findLiveReplyActionInternal(
        packageName: String,
        senderHint: String?,
        notificationKey: String?,
    ): GuardReplyAction? {
        if (packageName.isBlank()) return null
        val active = runCatching { activeNotifications }.getOrNull().orEmpty()
        if (active.isEmpty()) return null

        if (!notificationKey.isNullOrBlank()) {
            active.firstOrNull { it.key == notificationKey }?.let { sbn ->
                GuardNotificationReplier.extractReplyAction(sbn.notification)?.let { return it }
            }
        }

        val candidates = active
            .filter {
                it.packageName == packageName &&
                    it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0
            }
            .sortedByDescending { it.postTime }
        if (candidates.isEmpty()) return null

        val hint = senderHint?.trim().orEmpty()
        if (hint.isNotEmpty()) {
            candidates.firstOrNull { notificationMatchesSender(it.notification, hint) }?.let { sbn ->
                GuardNotificationReplier.extractReplyAction(sbn.notification)?.let { return it }
            }
        }
        candidates.forEach { sbn ->
            GuardNotificationReplier.extractReplyAction(sbn.notification)?.let { return it }
        }
        return null
    }

    private fun notificationMatchesSender(notification: Notification, hint: String): Boolean {
        val normalizedHint = hint.replace(Regex("[^+0-9]"), "")
        val values = listOf(
            Notification.EXTRA_TITLE,
            Notification.EXTRA_TITLE_BIG,
            Notification.EXTRA_SUB_TEXT,
            Notification.EXTRA_CONVERSATION_TITLE,
        ).mapNotNull { key ->
            notification.extras.getCharSequence(key)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        }
        return values.any { value ->
            value.contains(hint, ignoreCase = true) ||
                (normalizedHint.length >= 5 &&
                    value.replace(Regex("[^+0-9]"), "").contains(normalizedHint))
        }
    }

    private fun extractText(notification: Notification): String {
        val builder = StringBuilder()
        val seen = mutableSetOf<String>()
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification)
        if (style != null) {
            style.messages.takeLast(5).forEach { message ->
                appendUnique(builder, seen, message.text?.toString())
            }
        }
        val extras = notification.extras
        TEXT_KEYS.forEach { key ->
            appendUnique(builder, seen, extras.getCharSequence(key)?.toString())
        }
        notification.tickerText?.let { appendUnique(builder, seen, it.toString()) }
        extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.forEach { line ->
            appendUnique(builder, seen, line?.toString())
        }
        extras.getCharSequenceArray(Notification.EXTRA_REMOTE_INPUT_HISTORY)?.forEach { line ->
            appendUnique(builder, seen, line?.toString())
        }
        deepExtras(extras, builder, seen, 0)
        return builder.toString().replace(Regex("\\s+"), " ").trim()
    }

    private fun deepExtras(
        extras: Bundle,
        builder: StringBuilder,
        seen: MutableSet<String>,
        depth: Int,
    ) {
        if (depth > 2 || builder.length > MAX_TEXT_LENGTH) return
        extras.keySet().forEach { key ->
            if (key in SKIP_EXTRA_KEYS) return@forEach
            val value = runCatching { extras.get(key) }.getOrNull() ?: return@forEach
            when (value) {
                is CharSequence -> appendUnique(builder, seen, value.toString())
                is Array<*> -> value.forEach { element ->
                    when (element) {
                        is CharSequence -> appendUnique(builder, seen, element.toString())
                        is Bundle -> deepExtras(element, builder, seen, depth + 1)
                        is Notification.MessagingStyle.Message ->
                            appendUnique(builder, seen, element.text?.toString())
                        else -> Unit
                    }
                }
                is Bundle -> deepExtras(value, builder, seen, depth + 1)
                is Notification.MessagingStyle.Message ->
                    appendUnique(builder, seen, value.text?.toString())
                else -> Unit
            }
        }
    }

    private fun appendUnique(builder: StringBuilder, seen: MutableSet<String>, raw: String?) {
        val value = raw?.trim().orEmpty()
        if (value.length < 2 || value.length > MAX_EXTRA_TEXT) return
        if (builder.length > MAX_TEXT_LENGTH) return
        if (!seen.add(value)) return
        if (builder.isNotEmpty()) builder.append(' ')
        builder.append(value)
    }

    @Suppress("DEPRECATION")
    private fun extractSender(notification: Notification): String {
        val candidates = mutableListOf<String>()
        listOf(
            Notification.EXTRA_TITLE,
            Notification.EXTRA_TITLE_BIG,
            Notification.EXTRA_SUB_TEXT,
            Notification.EXTRA_CONVERSATION_TITLE,
        ).forEach { key ->
            notification.extras.getCharSequence(key)
                ?.toString()
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?.let(candidates::add)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            addPeopleCandidates(notification, candidates)
        }
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification)
        style?.messages?.lastOrNull()?.person?.let { person ->
            addPhoneCandidate(person.uri, candidates)
            person.name?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let(candidates::add)
        }
        val phone = candidates.firstOrNull { GuardSmsSender.isValidPhone(normalizePhone(it)) }
        return phone?.let(::normalizePhone) ?: candidates.firstOrNull().orEmpty()
    }

    @RequiresApi(Build.VERSION_CODES.P)
    @Suppress("DEPRECATION")
    private fun addPeopleCandidates(notification: Notification, candidates: MutableList<String>) {
        notification.extras.getParcelableArray(Notification.EXTRA_PEOPLE_LIST)?.forEach { raw ->
            if (raw is android.app.Person) {
                addPhoneCandidate(raw.uri, candidates)
                raw.name?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let(candidates::add)
            }
        }
    }

    private fun addPhoneCandidate(uri: String?, candidates: MutableList<String>) {
        val value = uri?.trim().orEmpty()
        if (value.isEmpty()) return
        if (value.startsWith("tel:", ignoreCase = true)) {
            candidates.add(value.substringAfter(':'))
        } else if (GuardSmsSender.isValidPhone(normalizePhone(value))) {
            candidates.add(value)
        }
    }

    private fun normalizePhone(value: String): String = value.replace(Regex("[^+0-9]"), "")

    private fun maskSender(sender: String): String {
        val value = sender.trim()
        if (value.isEmpty()) return ""
        if (GuardSmsSender.isValidPhone(normalizePhone(value))) return value.takeLast(4)
        return value.take(40)
    }

    private fun prune(now: Long) {
        if (recentlyHandled.size < 50) return
        val cutoff = now - 60_000L
        recentlyHandled.entries.removeAll { it.value < cutoff }
    }

    companion object {
        private const val TAG = "GuardNotif"
        private const val REBIND_DELAY_MS = 2_000L
        private const val MAX_TEXT_LENGTH = 4000
        private const val MAX_EXTRA_TEXT = 600

        @Volatile
        private var instance: GuardNotificationListenerService? = null

        fun isConnected(): Boolean = instance?.connected == true

        fun requestRebind(context: Context) {
            if (!GuardPermissions.isNotificationListenerEnabled(context)) return
            if (isConnected()) return
            try {
                NotificationListenerService.requestRebind(
                    ComponentName(context, GuardNotificationListenerService::class.java),
                )
                GuardRemoteLogger.logInfo(
                    context,
                    "notification",
                    "Notification listener rebind requested from app process",
                )
            } catch (error: Exception) {
                GuardRemoteLogger.logWarn(
                    context,
                    "notification",
                    "Notification listener rebind request failed: ${error.javaClass.simpleName}",
                )
            }
        }

        fun findLiveReplyAction(
            packageName: String,
            senderHint: String?,
            notificationKey: String?,
        ): GuardReplyAction? =
            instance?.findLiveReplyActionInternal(packageName, senderHint, notificationKey)

        private val TEXT_KEYS = listOf(
            Notification.EXTRA_TITLE,
            Notification.EXTRA_TEXT,
            Notification.EXTRA_BIG_TEXT,
            Notification.EXTRA_SUB_TEXT,
            Notification.EXTRA_SUMMARY_TEXT,
            Notification.EXTRA_CONVERSATION_TITLE,
            Notification.EXTRA_INFO_TEXT,
        )

        private val SKIP_EXTRA_KEYS = setOf(
            Notification.EXTRA_TEMPLATE,
            Notification.EXTRA_SMALL_ICON,
            Notification.EXTRA_LARGE_ICON,
            Notification.EXTRA_LARGE_ICON_BIG,
            Notification.EXTRA_PICTURE,
            Notification.EXTRA_BACKGROUND_IMAGE_URI,
            Notification.EXTRA_PEOPLE_LIST,
            Notification.EXTRA_MESSAGES,
            Notification.EXTRA_HISTORIC_MESSAGES,
            Notification.EXTRA_REMOTE_INPUT_HISTORY,
            "android.reduced.images",
        )
    }
}
