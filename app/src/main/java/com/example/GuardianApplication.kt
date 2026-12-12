package com.example

import android.app.Application
import android.util.Log
import com.example.data.local.GuardianDatabase
import com.example.data.local.UserPreferencesRepository
import com.example.data.repository.GuardianRepository
import com.example.guard.GuardController
import com.example.guard.GuardCoroutines
import com.example.guard.GuardDeviceLogWorker
import com.example.guard.GuardNotificationListenerService
import com.example.guard.GuardPermissions
import com.example.guard.GuardPreferencesRepository
import com.example.guard.GuardPushTokenRegistrar
import com.example.guard.GuardRemoteConfig
import com.example.guard.GuardRemoteLogger
import com.example.guard.GuardRuntimeStore
import com.example.guard.GuardTelemetryWorker
import com.example.guard.GuardUpdateManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch

class GuardianApplication : Application() {
    private val appScope = CoroutineScope(
        SupervisorJob() + Dispatchers.IO + GuardCoroutines.logHandler(TAG),
    )

    lateinit var database: GuardianDatabase
        private set
    lateinit var preferencesRepository: UserPreferencesRepository
        private set
    lateinit var repository: GuardianRepository
        private set
    lateinit var guardPreferencesRepository: GuardPreferencesRepository
        private set

    override fun onCreate() {
        super.onCreate()
        database = GuardianDatabase.getInstance(this)
        preferencesRepository = UserPreferencesRepository(this)
        repository = GuardianRepository(this, database, preferencesRepository)
        guardPreferencesRepository = GuardPreferencesRepository(this)
        GuardRemoteLogger.install(this)
        runCatching { GuardNotificationListenerService.requestRebind(this) }
            .onFailure {
                Log.w(TAG, "Unable to restore notification listener binding", it)
            }
        runCatching {
            val permissions = GuardPermissions.snapshot(this)
            GuardRemoteLogger.logInfo(
                this,
                "app",
                "Guardian application started",
                mapOf(
                    "lockdown_active" to GuardRuntimeStore(this).isLockdownActive.toString(),
                    "notification_listener" to permissions.notificationListener.toString(),
                    "accessibility" to permissions.accessibility.toString(),
                    "battery_optimized" to (!permissions.batteryOptimizationIgnored).toString(),
                ),
            )
        }.onFailure {
            GuardRemoteLogger.logWarn(this, "app", "Startup diagnostics failed: ${it.javaClass.simpleName}")
        }
        runCatching { GuardRuntimeStore(this).hydrateRuntimeState() }
            .onFailure {
                Log.w(TAG, "Unable to hydrate guard runtime state", it)
                GuardRemoteLogger.logError(
                    this,
                    "app",
                    "Unable to hydrate guard runtime state: ${it.javaClass.simpleName}",
                )
            }
        appScope.launch {
            runCatching { GuardRemoteConfig.refresh(this@GuardianApplication) }
            runCatching { GuardUpdateManager.check(this@GuardianApplication) }
            GuardPushTokenRegistrar.register(this@GuardianApplication)
            GuardTelemetryWorker.schedulePeriodic(this@GuardianApplication)
            GuardTelemetryWorker.enqueue(this@GuardianApplication)
            if (GuardRemoteLogger.ENABLED) {
                GuardDeviceLogWorker.schedulePeriodic(this@GuardianApplication)
                GuardDeviceLogWorker.enqueue(this@GuardianApplication)
            } else {
                GuardDeviceLogWorker.cancel(this@GuardianApplication)
            }
        }
        appScope.launch {
            repository.ensureSeeded()
            runCatching { repository.retryPendingEmergencyContactSync() }
                .onFailure {
                    GuardRemoteLogger.logWarn(
                        this@GuardianApplication,
                        "contacts",
                        "Emergency contact retry failed: ${it.javaClass.simpleName}",
                    )
                }
            runCatching { repository.restorePrimaryEmergencyContactFromRemote() }
                .onFailure {
                    GuardRemoteLogger.logWarn(
                        this@GuardianApplication,
                        "contacts",
                        "Emergency contact restore failed: ${it.javaClass.simpleName}",
                    )
                }
        }
        appScope.launch {
            preferencesRepository.migrateLegacySecrets()
        }
        appScope.launch {
            guardPreferencesRepository.settingsFlow.collect { settings ->
                GuardController.setArmed(settings.armed)
                GuardRemoteLogger.setTesterName(this@GuardianApplication, settings.testerName)
            }
        }
    }

    companion object {
        private const val TAG = "GuardianApplication"
    }
}
