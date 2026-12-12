package com.example.guard

object GuardPowerMenuDetector {
    private val systemUiPackages = setOf(
        "com.android.systemui",
        "com.android.internal.systemui",
        "com.google.android.systemui",
        "com.miui.systemui",
        "com.oplus.systemui",
        "com.coloros.systemui",
        "com.oneplus.systemui",
        "com.vivo.systemui",
        "com.iqoo.systemui",
        "com.transsion.systemui",
        "com.motorola.systemui",
        "com.huawei.systemui",
        "com.hihonor.systemui",
        "com.asus.systemui",
        "com.sonyericsson.systemui",
        "com.lge.systemui",
        "com.nothing.systemui",
        "com.meizu.systemui",
        "com.zte.systemui",
        "com.tcl.systemui",
        "com.lenovo.systemui",
        "com.htc.systemui",
        "com.sharp.systemui",
    )

    private val unambiguousPowerPackages = setOf(
        "com.sec.android.app.poweroff",
        "com.samsung.android.app.poweroff",
        "com.samsung.android.globalactions",
        "com.sec.android.globalactions",
        "com.miui.poweroff",
        "com.miui.globalactions",
        "com.oplus.globalactions",
        "com.coloros.globalactions",
        "com.oneplus.globalactions",
        "com.oplus.poweroff",
        "com.coloros.poweroff",
        "com.oneplus.poweroff",
        "com.vivo.poweroff",
        "com.iqoo.poweroff",
        "com.transsion.poweroff",
        "com.motorola.poweroff",
        "com.huawei.poweroff",
        "com.hihonor.poweroff",
        "com.asus.poweroff",
        "com.sonyericsson.poweroff",
        "com.lge.poweroff",
        "com.hmdglobal.poweroff",
        "com.nothing.poweroff",
        "com.meizu.poweroff",
        "com.zte.poweroff",
        "com.tcl.poweroff",
        "com.lenovo.poweroff",
        "com.htc.poweroff",
        "com.sharp.poweroff",
    )

    private val ambiguousPowerPackages = setOf(
        "android",
        "com.miui.home",
        "com.miui.powerkeeper",
        "com.miui.securitycenter",
    )

    private val safeWindowPackages = setOf(
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
        "com.android.incallui",
        "com.google.android.dialer",
        "com.android.dialer",
        "com.android.emergency",
        "com.android.phone",
        "com.android.server.telecom",
    )

    private val classMarkers = listOf(
        "globalactions",
        "global_actions",
        "poweroff",
        "power_off",
        "powermenu",
        "power_menu",
        "powerdialog",
        "power_dialog",
        "poweraction",
        "shutdown",
        "reboot",
    )

    private val strongTextMarkers = listOf(
        "power off",
        "shut down",
        "shutdown",
        "turn off",
        "power menu",
        "পাওয়ার অফ",
        "শাটডাউন",
        "শাট ডাউন",
        "বন্ধ করুন",
        "পাওয়ার মেনু",
        "पावर ऑफ",
        "बंद करें",
        "शट डाउन",
        "关机",
        "关闭电源",
        "电源菜单",
        "apagar el dispositivo",
        "apagar",
        "desligar o dispositivo",
        "desligar",
        "matikan perangkat",
        "matikan",
        "tắt nguồn",
        "ปิดเครื่อง",
        "إيقاف التشغيل",
        "выключить",
        "отключить питание",
        "kapat",
        "güç menüsü",
        "éteindre",
        "menu d'alimentation",
        "ausschalten",
        "herunterfahren",
        "spegni",
        "uitschakelen",
        "wyłącz",
        "вимкнути",
        "電源を切る",
        "シャットダウン",
        "전원 끄기",
        "종료",
        "i-off",
    )

    private val weakTextMarkers = listOf(
        "restart",
        "reboot",
        "রিস্টার্ট",
        "রিবুট",
        "रीस्टार्ट",
        "重启",
        "重新启动",
        "reiniciar",
        "mulai ulang",
        "hidupkan ulang",
        "khởi động lại",
        "รีสตาร์ท",
        "รีบูต",
        "إعادة التشغيل",
        "перезагрузка",
        "yeniden başlat",
        "redémarrer",
        "neu starten",
        "riavvia",
        "opnieuw opstarten",
        "uruchom ponownie",
        "перезавантажити",
        "再起動",
        "다시 시작",
        "mulakan semula",
        "i-restart",
    )

    private val nonPowerClassMarkers = listOf(
        "statusbar",
        "status_bar",
        "navigationbar",
        "navigation_bar",
        "notification",
        "notificationpanel",
        "notification_panel",
        "shade",
        "volume",
        "quick",
        "quick_settings",
        "qspanel",
        "keyguard",
        "lockscreen",
        "lock_screen",
        "recents",
        "screenshot",
        "toast",
        "inputmethod",
        "heads_up",
    )

    private val notificationShadeMarkers = listOf(
        "notificationshade",
        "notification_shade",
        "notificationpanel",
        "notification_panel",
        "shade",
        "statusbar",
        "status_bar",
        "quick_settings",
        "quicksettings",
        "qs_panel",
        "qspanel",
        "quick_panel",
        "quickpanel",
        "controlcenter",
        "control_center",
        "control center",
        "heads_up",
        "headsup",
    )

    private val emergencyMarkers = listOf(
        "emergency",
        "জরুরি",
        "आपातकाल",
        "紧急",
        "emergencia",
        "emergência",
        "darurat",
        "khẩn cấp",
        "طوارئ",
        "экстренный",
        "acil",
        "urgence",
        "notfall",
        "emergenza",
        "noodgeval",
        "nagły",
        "аварійний",
        "緊急",
        "긴급",
        "kecemasan",
    )

    private val dismissLabels = listOf(
        "cancel",
        "close",
        "dismiss",
        "back",
        "not now",
        "বাতিল",
        "পেছনে",
        "रद्द करें",
        "取消",
        "cancelar",
        "fechar",
        "batal",
        "tutup",
        "hủy",
        "إلغاء",
        "отмена",
        "iptal",
        "annuler",
        "abbrechen",
        "annulla",
        "sluiten",
        "anuluj",
        "скасувати",
        "キャンセル",
        "취소",
        "kanselahin",
    )

    fun isSystemUiLikePackage(packageName: String): Boolean =
        packageName.lowercase() in systemUiPackages

    fun isNotificationShadeLike(title: String, className: String): Boolean {
        val value = "$title $className".lowercase()
        return notificationShadeMarkers.any { value.contains(it) }
    }

    fun isPotentialPowerMenuPackage(packageName: String): Boolean {
        val pkg = packageName.lowercase()
        return pkg in systemUiPackages || pkg in ambiguousPowerPackages || pkg in unambiguousPowerPackages
    }

    fun isSafeWindowPackage(packageName: String): Boolean =
        packageName.lowercase() in safeWindowPackages

    fun looksLikePowerWindowClass(className: String): Boolean {
        val classLower = className.lowercase()
        if (classLower.isBlank()) return false
        if (isNotificationShadeLike("", classLower)) return false
        if (nonPowerClassMarkers.any { classLower.contains(it) }) return false
        return classMarkers.any { classLower.contains(it) }
    }

    fun isLockScreenLike(title: String, className: String): Boolean {
        val value = "$title $className".lowercase()
        return value.contains("keyguard") ||
            value.contains("lockscreen") ||
            value.contains("lock_screen")
    }

    fun looksLikePowerTitle(title: String): Boolean {
        val titleLower = title.lowercase()
        if (titleLower.isBlank()) return false
        if (isNotificationShadeLike(titleLower, "")) return false
        if (nonPowerClassMarkers.any { titleLower.contains(it) }) return false
        return strongTextMarkers.any { titleLower.contains(it) }
    }

    fun looksLikePowerText(text: String): Boolean {
        val textLower = text.lowercase()
        if (textLower.isBlank()) return false
        return strongTextMarkers.any { textLower.contains(it) }
    }

    fun isProbablePowerWindow(packageName: String, className: String): Boolean {
        val pkg = packageName.lowercase()
        if (pkg in unambiguousPowerPackages) return true
        if (pkg !in systemUiPackages && pkg !in ambiguousPowerPackages) return false
        val classLower = className.lowercase()
        if (nonPowerClassMarkers.any { classLower.contains(it) }) return false
        return classMarkers.any { classLower.contains(it) }
    }

    fun looksLikePowerMenu(
        packageName: String,
        className: String,
        text: String,
        windowTitle: String = "",
    ): Boolean {
        val pkg = packageName.lowercase()
        if (pkg in unambiguousPowerPackages) return true
        if (pkg !in systemUiPackages && pkg !in ambiguousPowerPackages) return false
        if (isNotificationShadeLike(windowTitle, className)) return false

        val classLower = className.lowercase()
        val textLower = "$text $windowTitle".lowercase()

        if (classMarkers.any { classLower.contains(it) }) return true
        if (nonPowerClassMarkers.any { classLower.contains(it) }) return false

        if (strongTextMarkers.any { textLower.contains(it) }) {
            if (pkg in systemUiPackages) {
                val hasWeakMarker = weakTextMarkers.any { textLower.contains(it) }
                val hasEmergency = emergencyMarkers.any { textLower.contains(it) }
                if (!hasWeakMarker && !hasEmergency) return false
            }
            return true
        }

        val weakHits = weakTextMarkers.count { textLower.contains(it) }
        if (weakHits >= 2) return true

        val hasEmergency = emergencyMarkers.any { textLower.contains(it) }
        return hasEmergency && weakHits >= 1
    }

    fun dismissLabels(): List<String> = dismissLabels
}
