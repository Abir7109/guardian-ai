package com.example.data.repository

import android.content.Context
import android.net.Uri
import com.example.data.local.ChatMessageEntity
import com.example.data.local.ChecklistItemEntity
import com.example.data.local.ContactShareLogEntity
import com.example.data.local.EmergencyResourceEntity
import com.example.data.local.GuardianDatabase
import com.example.data.local.IncidentEntity
import com.example.data.local.IncidentEventEntity
import com.example.data.local.IncidentEvidenceEntity
import com.example.data.local.SyncOutboxEntity
import com.example.data.local.TrustedContactEntity
import com.example.data.local.UserPreferencesRepository
import com.example.data.local.UserSessionPrefs
import com.example.data.remote.ActionPlanReq
import com.example.data.remote.AiChatReq
import com.example.data.remote.AuthLoginReq
import com.example.data.remote.AuthRegisterReq
import com.example.data.remote.EmergencyContactUpsertReq
import com.example.data.remote.GuardianApiService
import com.example.data.remote.IncidentAgentReq
import com.example.data.remote.ReportDraftReq
import com.example.data.remote.SyncBatchReq
import com.example.data.remote.SyncOutboxItemDto
import com.example.data.sync.IncidentSyncWorker
import com.example.domain.IncidentDossier
import com.example.domain.IncidentDossierAction
import com.example.domain.IncidentDossierCitation
import com.example.domain.LocalActionPlan
import com.example.domain.LocalActionPlanStep
import com.example.domain.LocalSecurityEngine
import com.example.guard.GuardCaseFileBuilder
import com.example.guard.GuardNotificationHelper
import com.example.guard.GuardTelemetryWorker
import com.example.security.KeystoreCryptoManager
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

enum class EmergencyContactSyncState { SYNCED, PENDING, INVALID }

data class EmergencyContactSaveResult(
    val state: EmergencyContactSyncState,
    val message: String,
) {
    val saved: Boolean get() = state != EmergencyContactSyncState.INVALID
    val synced: Boolean get() = state == EmergencyContactSyncState.SYNCED
}

class GuardianRepository(
    private val context: Context,
    private val db: GuardianDatabase,
    val prefsRepo: UserPreferencesRepository,
    private val api: GuardianApiService = GuardianApiService.create(context),
) {
    val localEngine = LocalSecurityEngine(context)

    val prefsFlow: Flow<UserSessionPrefs> = prefsRepo.prefsFlow
    val incidentsFlow: Flow<List<IncidentEntity>> = db.incidentDao().observeAllIncidents()
    val recentEventsFlow: Flow<List<IncidentEventEntity>> = db.incidentDao().observeRecentEvents()
    val checklistFlow: Flow<List<ChecklistItemEntity>> = db.checklistDao().observeAllItems()
    val contactsFlow: Flow<List<TrustedContactEntity>> = db.trustedContactDao().observeContacts()
    val primaryEmergencyContactFlow: Flow<TrustedContactEntity?> =
        db.trustedContactDao().observePrimaryEmergencyContact()
    val shareLogsFlow: Flow<List<ContactShareLogEntity>> = db.trustedContactDao().observeShareLogs()
    val resourcesFlow: Flow<List<EmergencyResourceEntity>> = db.resourceDao().observeResources()
    val outboxFlow: Flow<List<SyncOutboxEntity>> = db.syncOutboxDao().observeOutbox()
    val chatMessagesFlow: Flow<List<ChatMessageEntity>> = db.chatDao().observeMessages()

    fun observeIncident(id: String): Flow<IncidentEntity?> = db.incidentDao().observeIncident(id)
    fun observeEvents(incidentId: String): Flow<List<IncidentEventEntity>> = db.incidentDao().observeEventsForIncident(incidentId)
    fun observeEvidence(incidentId: String): Flow<List<IncidentEvidenceEntity>> = db.incidentDao().observeEvidenceForIncident(incidentId)

    suspend fun ensureSeeded() {
        if (db.checklistDao().countItems() == 0) {
            db.checklistDao().insertAll(GuardianDatabase.defaultChecklistSeed())
        }
        if (db.resourceDao().countResources() == 0) {
            db.resourceDao().insertAll(GuardianDatabase.defaultResourcesSeed())
        }
    }

    suspend fun loginRemoteOrError(email: String, password: String): Result<Unit> {
        return try {
            val resp = api.login(AuthLoginReq(email.trim(), password))
            if (resp.isSuccessful && resp.body() != null) {
                val b = resp.body()!!
                prefsRepo.setSession(b.fullName, b.email, b.accessToken, b.refreshToken, offlineOnly = false)
                GuardNotificationHelper.clearBlockedNotification(context)
                runCatching { retryPendingEmergencyContactSync() }
                runCatching { restorePrimaryEmergencyContactFromRemote() }
                Result.success(Unit)
            } else {
                val detail = runCatching {
                    JSONObject(resp.errorBody()?.string().orEmpty()).optString("detail")
                }.getOrDefault("")
                val message = if (resp.code() == 403 && detail.isNotBlank()) {
                    detail
                } else {
                    "Server login failed (${resp.code()}) — verify credentials or continue Offline Mode."
                }
                Result.failure(Exception(message))
            }
        } catch (e: KeystoreCryptoManager.SecureStorageException) {
            Result.failure(Exception("Secure storage unavailable (${e.message}). Login was not saved."))
        } catch (ex: Exception) {
            Result.failure(Exception("Backend unreachable (${ex.message}). You can use Local Offline Mode safely."))
        }
    }

    suspend fun registerRemoteOrOffline(
        fullName: String,
        email: String,
        password: String,
        phone: String?,
        language: String,
    ): Result<String> {
        return try {
            val resp = api.register(AuthRegisterReq(email.trim(), password, fullName.trim(), phone, language))
            if (resp.isSuccessful && resp.body() != null) {
                val b = resp.body()!!
                prefsRepo.setSession(b.fullName, b.email, b.accessToken, b.refreshToken, offlineOnly = false)
                runCatching { retryPendingEmergencyContactSync() }
                runCatching { restorePrimaryEmergencyContactFromRemote() }
                Result.success("Registered with backend")
            } else {
                Result.failure(Exception("Registration error (${resp.code()})"))
            }
        } catch (_: Exception) {
            // Allow graceful local-first workspace if backend server isn't running
            prefsRepo.setSession(fullName.ifBlank { "Guardian User" }, email, "", "", offlineOnly = true)
            Result.success("Offline local workspace created")
        }
    }

    suspend fun activateOfflineWorkspace(name: String) {
        prefsRepo.setSession(name.ifBlank { "Guardian User" }, "offline@local", "", "", offlineOnly = true)
    }

    suspend fun createIncidentOfflineFirst(
        category: String,
        title: String,
        description: String,
        deviceBrand: String,
        deviceModel: String,
        rawImei: String,
        locationLabel: String,
        latitude: Double?,
        longitude: Double?,
        accuracy: Float?,
        locationConsent: Boolean,
        status: String = "active",
    ): String {
        val now = System.currentTimeMillis()
        val cleanImei = rawImei.filter { it.isDigit() }
        val encryptedImei = if (cleanImei.isNotBlank()) {
            runCatching { KeystoreCryptoManager.encrypt(cleanImei) }.getOrDefault("")
        } else {
            ""
        }
        val last4 = if (cleanImei.length >= 4) cleanImei.takeLast(4) else ""
        val id = UUID.randomUUID().toString()

        val inc = IncidentEntity(
            id = id,
            category = category,
            status = status,
            title = title.trim(),
            description = description.trim(),
            occurredAtMillis = now,
            deviceBrand = deviceBrand.trim(),
            deviceModel = deviceModel.trim(),
            imeiEncrypted = encryptedImei,
            imeiLast4 = last4,
            locationLabel = locationLabel.trim(),
            latitude = if (locationConsent) latitude else null,
            longitude = if (locationConsent) longitude else null,
            locationAccuracyMeters = if (locationConsent) accuracy else null,
            locationConsentGranted = locationConsent,
            syncStatus = "pending",
            createdAtMillis = now,
            updatedAtMillis = now,
        )
        db.incidentDao().upsertIncident(inc)
        db.incidentDao().insertEvent(
            IncidentEventEntity(
                incidentId = id,
                eventType = "incident_created",
                note = "Incident logged locally (${category.replace('_', ' ')})",
                eventTimestampMillis = now,
            )
        )

        val payload = JSONObject().apply {
            put("client_incident_id", id)
            put("category", category)
            put("status", status)
            put("title", inc.title)
            put("description", inc.description)
            put("device_brand", inc.deviceBrand)
            put("device_model", inc.deviceModel)
            if (cleanImei.isNotBlank()) put("imei", cleanImei)
            put("location_label", inc.locationLabel)
            put("consent_granted", locationConsent)
            if (accuracy != null) put("accuracy_meters", accuracy.toDouble())
            if (locationConsent && latitude != null && longitude != null) {
                put("latitude", latitude)
                put("longitude", longitude)
            }
        }
        db.syncOutboxDao().enqueue(
            SyncOutboxEntity(
                clientEventId = "inc-$id",
                entityType = "incident_upsert",
                payloadJson = payload.toString(),
                originalTimestampMillis = now,
            )
        )
        IncidentSyncWorker.enqueue(context)
        return id
    }

    suspend fun generateGuardCaseFile(incidentId: String, triggerSource: String): String? {
        val incident = db.incidentDao().getIncidentById(incidentId) ?: return null
        val events = db.incidentDao().getEventsForIncident(incidentId)
        val completedActions = checklistFlow.first()
            .filter { it.isCompleted }
            .map { it.titleEn.ifBlank { it.titleBn } }
            .filter { it.isNotBlank() }
        val draft = GuardCaseFileBuilder.build(incident, events, completedActions)
        val now = System.currentTimeMillis()
        val payload = JSONObject().apply {
            put("client_incident_id", incident.id)
            put("trigger_source", triggerSource)
            put("generated_at", isoUtc(now))
            put("draft_text", draft.text)
            put("missing_information", JSONArray(draft.missingInformation))
            put("timeline_count", events.size)
        }
        db.incidentDao().upsertIncident(
            incident.copy(
                reportDraftText = draft.text,
                updatedAtMillis = now,
            )
        )
        db.incidentDao().insertEvent(
            IncidentEventEntity(
                id = UUID.randomUUID().toString(),
                incidentId = incident.id,
                eventType = "case_file_generated",
                note = "On-device case-file draft generated (DRAFT ONLY)",
                eventTimestampMillis = now,
            )
        )
        db.syncOutboxDao().enqueue(
            SyncOutboxEntity(
                clientEventId = "casefile-${incident.id}-$now",
                entityType = "incident_case_file",
                payloadJson = payload.toString(),
                originalTimestampMillis = now + 1,
            )
        )
        IncidentSyncWorker.enqueue(context)
        return draft.text
    }

    private fun isoUtc(millis: Long): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return formatter.format(Date(millis))
    }

    suspend fun addTimelineObservation(incidentId: String, note: String, eventType: String = "observation") {
        val now = System.currentTimeMillis()
        val evId = UUID.randomUUID().toString()
        db.incidentDao().insertEvent(
            IncidentEventEntity(
                id = evId,
                incidentId = incidentId,
                eventType = eventType,
                note = note.trim(),
                eventTimestampMillis = now,
            )
        )
        val payload = JSONObject().apply {
            put("client_incident_id", incidentId)
            put("event_type", eventType)
            put("note", note.trim())
        }
        db.syncOutboxDao().enqueue(
            SyncOutboxEntity(
                clientEventId = evId,
                entityType = "incident_event",
                payloadJson = payload.toString(),
                originalTimestampMillis = now,
            )
        )
        IncidentSyncWorker.enqueue(context)
    }

    private suspend fun enqueueIncidentUpsert(
        incident: IncidentEntity,
        suffix: String,
        rawImei: String? = null,
    ) {
        val now = System.currentTimeMillis()
        val cleanImei = rawImei
            ?.filter { it.isDigit() }
            ?.takeIf { it.isNotBlank() }
            ?: KeystoreCryptoManager.decrypt(incident.imeiEncrypted).filter { it.isDigit() }
        val payload = JSONObject().apply {
            put("client_incident_id", incident.id)
            put("category", incident.category)
            put("status", incident.status)
            put("title", incident.title)
            put("description", incident.description)
            put("device_brand", incident.deviceBrand)
            put("device_model", incident.deviceModel)
            if (cleanImei.isNotBlank()) put("imei", cleanImei)
            if (incident.locationLabel.isNotBlank()) put("location_label", incident.locationLabel)
            put("consent_granted", incident.locationConsentGranted)
            incident.locationAccuracyMeters?.let { put("accuracy_meters", it.toDouble()) }
            if (incident.locationConsentGranted &&
                incident.latitude != null &&
                incident.longitude != null
            ) {
                put("latitude", incident.latitude)
                put("longitude", incident.longitude)
            }
        }
        db.syncOutboxDao().enqueue(
            SyncOutboxEntity(
                clientEventId = "upd-${incident.id}-$now-$suffix",
                entityType = "incident_upsert",
                payloadJson = payload.toString(),
                originalTimestampMillis = now,
            )
        )
    }

    suspend fun transitionIncidentStatus(incidentId: String, nextStatus: String) {
        val current = db.incidentDao().getIncidentById(incidentId) ?: return
        val allowed = mapOf(
            "draft" to setOf("active", "submitted_for_review", "cancelled"),
            "active" to setOf("submitted_for_review", "closed", "cancelled"),
            "submitted_for_review" to setOf("additional_info_requested", "cancelled"),
            "additional_info_requested" to setOf("submitted_for_review", "cancelled"),
        )
        if (nextStatus !in (allowed[current.status] ?: emptySet())) return
        val now = System.currentTimeMillis()
        val updated = current.copy(status = nextStatus, updatedAtMillis = now, syncStatus = "pending")
        db.incidentDao().upsertIncident(updated)
        // The server records the status transition from the upsert itself, so keep
        // the timeline entry local and avoid duplicating it during event sync.
        db.incidentDao().insertEvent(
            IncidentEventEntity(
                incidentId = incidentId,
                eventType = "status_changed",
                note = "Status changed from ${current.status} to $nextStatus",
                eventTimestampMillis = now,
            )
        )
        enqueueIncidentUpsert(updated, "status")
        IncidentSyncWorker.enqueue(context)
    }

    suspend fun updateIncidentDetails(
        incidentId: String,
        description: String,
        locationLabel: String,
        deviceBrand: String,
        deviceModel: String,
        rawImei: String?,
    ) {
        val current = db.incidentDao().getIncidentById(incidentId) ?: return
        val cleanImei = rawImei?.filter { it.isDigit() } ?: ""
        val enc = if (cleanImei.isNotBlank()) {
            runCatching { KeystoreCryptoManager.encrypt(cleanImei) }.getOrDefault(current.imeiEncrypted)
        } else {
            current.imeiEncrypted
        }
        val last4 = if (cleanImei.length >= 4) cleanImei.takeLast(4) else current.imeiLast4
        val updated = current.copy(
            description = description.trim(),
            locationLabel = locationLabel.trim(),
            deviceBrand = deviceBrand.trim(),
            deviceModel = deviceModel.trim(),
            imeiEncrypted = enc,
            imeiLast4 = last4,
            updatedAtMillis = System.currentTimeMillis(),
            syncStatus = "pending",
        )
        db.incidentDao().upsertIncident(updated)
        enqueueIncidentUpsert(updated, "details", cleanImei.ifBlank { null })
        addTimelineObservation(incidentId, "Incident details updated locally", "details_updated")
    }

    suspend fun attachEvidenceUri(incidentId: String, uriString: String, displayName: String, notes: String) {
        // Photo Picker grants are transient; copy the bytes into app-private storage
        // so evidence stays available after process death or reboot.
        val evidenceDir = File(context.filesDir, "evidence").apply { mkdirs() }
        val safeName = displayName
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .take(80)
            .ifBlank { "evidence.jpg" }
        val target = File(evidenceDir, "${UUID.randomUUID()}_$safeName")
        val persistedUri = runCatching {
            context.contentResolver.openInputStream(Uri.parse(uriString))?.use { input ->
                FileOutputStream(target).use { output -> input.copyTo(output) }
            } ?: throw IllegalStateException("Selected file could not be read")
            Uri.fromFile(target).toString()
        }.getOrDefault(uriString)

        db.incidentDao().insertEvidence(
            IncidentEvidenceEntity(
                incidentId = incidentId,
                uriString = persistedUri,
                displayName = displayName,
                notes = notes,
            )
        )
        addTimelineObservation(incidentId, "Evidence attached: $displayName", "evidence_added")
    }

    suspend fun attachGuardCapture(
        incidentId: String,
        file: File,
        cameraLabel: String,
        capturedAtMillis: Long,
    ) {
        db.incidentDao().insertEvidence(
            IncidentEvidenceEntity(
                incidentId = incidentId,
                uriString = Uri.fromFile(file).toString(),
                displayName = "Intruder photo ($cameraLabel camera)",
                notes = "Automatically captured during a Guard emergency trigger.",
                createdAtMillis = capturedAtMillis,
            )
        )
        addTimelineObservation(
            incidentId,
            "Intruder photo captured from $cameraLabel camera",
            "guard_capture",
        )
    }

    suspend fun toggleChecklistItem(item: ChecklistItemEntity) {
        val now = System.currentTimeMillis()
        val next = !item.isCompleted
        db.checklistDao().updateItem(
            item.copy(
                isCompleted = next,
                completedAtMillis = if (next) now else null,
            )
        )
        val payload = JSONObject().apply {
            put("category", item.category)
            put("is_completed", next)
            put("notes", item.notes)
        }
        db.syncOutboxDao().enqueue(
            SyncOutboxEntity(
                clientEventId = "chk-${item.category}-$now",
                entityType = "checklist_toggle",
                payloadJson = payload.toString(),
                originalTimestampMillis = now,
            )
        )
        IncidentSyncWorker.enqueue(context)
    }

    suspend fun updateChecklistNotes(item: ChecklistItemEntity, notes: String) {
        db.checklistDao().updateItem(item.copy(notes = notes))
    }

    suspend fun addTrustedContact(name: String, relation: String, rawPhone: String, smsConsent: Boolean) {
        val clean = rawPhone.trim()
        val masked = "*".repeat((clean.length - 4).coerceAtLeast(0)) + clean.takeLast(4)
        val encryptedPhone = runCatching { KeystoreCryptoManager.encrypt(clean) }.getOrElse {
            throw KeystoreCryptoManager.SecureStorageException(
                "Secure storage is unavailable; trusted contact was not saved",
                it,
            )
        }
        db.trustedContactDao().insertContact(
            TrustedContactEntity(
                name = name.trim(),
                relationshipLabel = relation.trim(),
                phoneEncrypted = encryptedPhone,
                phoneMasked = masked,
                notifySmsConsent = smsConsent,
                syncStatus = "local_only",
            )
        )
    }

    suspend fun getPrimaryEmergencyContact(): TrustedContactEntity? =
        db.trustedContactDao().getPrimaryEmergencyContact()

    suspend fun savePrimaryEmergencyContact(
        name: String,
        relation: String,
        rawPhone: String,
        preferredLanguage: String,
        consent: Boolean,
        existing: TrustedContactEntity? = null,
    ): EmergencyContactSaveResult {
        val cleanName = name.trim()
        val cleanRelation = relation.trim().ifBlank { "Family" }
        if (cleanName.length < 2) {
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.INVALID,
                "Enter the contact's full name.",
            )
        }
        if (!consent) {
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.INVALID,
                "Explicit consent is required for automated calls, SMS, and the draft case file.",
            )
        }
        val phone = normalizeLocalPhone(rawPhone)
            ?: return EmergencyContactSaveResult(
                EmergencyContactSyncState.INVALID,
                "Use a Bangladesh number like 01712345678 or full E.164.",
            )
        val encryptedPhone = runCatching { KeystoreCryptoManager.encrypt(phone) }.getOrElse {
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.INVALID,
                "Secure storage is unavailable; the contact was not saved.",
            )
        }
        val id = existing?.id ?: UUID.randomUUID().toString()
        val clientContactId = existing?.clientContactId?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString()
        val contact = TrustedContactEntity(
            id = id,
            name = cleanName,
            relationshipLabel = cleanRelation,
            phoneEncrypted = encryptedPhone,
            phoneMasked = maskLocalPhone(phone),
            notifySmsConsent = true,
            createdAtMillis = existing?.createdAtMillis ?: System.currentTimeMillis(),
            clientContactId = clientContactId,
            isPrimaryEmergency = true,
            emergencyConsent = true,
            preferredLanguage = if (preferredLanguage == "bn") "bn" else "en",
            syncStatus = "pending",
        )
        db.trustedContactDao().clearOtherPrimaryContacts(id)
        db.trustedContactDao().insertContact(contact)
        return syncEmergencyContact(contact)
    }

    suspend fun retryPendingEmergencyContactSync(): Int {
        val prefs = prefsFlow.first()
        if (prefs.offlineModeOnly || prefs.accessToken.isBlank()) return 0
        var synced = 0
        db.trustedContactDao().getPendingSyncContacts().forEach { contact ->
            if (contact.syncStatus == "delete_pending") {
                if (contact.clientContactId.isBlank()) {
                    db.trustedContactDao().deleteContact(contact.id)
                    synced += 1
                } else {
                    val deleted = runCatching {
                        val resp = api.deleteEmergencyContact(
                            "Bearer ${prefs.accessToken}",
                            contact.clientContactId,
                        )
                        resp.isSuccessful || resp.code() == 404
                    }.getOrDefault(false)
                    if (deleted) {
                        db.trustedContactDao().deleteContact(contact.id)
                        synced += 1
                    }
                }
            } else if (contact.isPrimaryEmergency && contact.emergencyConsent &&
                contact.clientContactId.isNotBlank()
            ) {
                if (syncEmergencyContact(contact).synced) synced += 1
            }
        }
        return synced
    }

    suspend fun restorePrimaryEmergencyContactFromRemote(): Boolean {
        val prefs = prefsFlow.first()
        if (prefs.offlineModeOnly || prefs.accessToken.isBlank()) return false
        if (db.trustedContactDao().getPrimaryEmergencyContact() != null) return false
        val resp = runCatching {
            api.listEmergencyContacts("Bearer ${prefs.accessToken}")
        }.getOrNull() ?: return false
        if (!resp.isSuccessful) return false
        val remote = resp.body().orEmpty().firstOrNull {
            it.isPrimaryEmergency && it.emergencyConsent && !it.phone.isNullOrBlank()
        } ?: return false
        val phone = remote.phone?.trim().orEmpty()
        if (phone.isBlank()) return false
        val encryptedPhone = runCatching { KeystoreCryptoManager.encrypt(phone) }.getOrNull()
            ?: return false
        val clientContactId = remote.clientContactId?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString()
        val contact = TrustedContactEntity(
            name = remote.name,
            relationshipLabel = remote.relationshipLabel.ifBlank { "Family" },
            phoneEncrypted = encryptedPhone,
            phoneMasked = remote.phoneMasked.ifBlank { maskLocalPhone(phone) },
            isVerified = remote.isVerified,
            notifySmsConsent = remote.notifySmsConsent,
            clientContactId = clientContactId,
            isPrimaryEmergency = true,
            emergencyConsent = true,
            preferredLanguage = if (remote.preferredLanguage == "bn") "bn" else "en",
            syncStatus = "synced",
        )
        db.trustedContactDao().deleteContactByClientId(clientContactId)
        db.trustedContactDao().clearOtherPrimaryContacts(contact.id)
        db.trustedContactDao().insertContact(contact)
        return true
    }

    suspend fun deleteTrustedContact(id: String): String {
        val prefs = prefsFlow.first()
        val contact = db.trustedContactDao().getContactById(id)
            ?: return "Contact was already removed."
        val clientId = contact.clientContactId
        val needsRemoteDelete = contact.syncStatus == "synced" && clientId.isNotBlank()
        if (!needsRemoteDelete) {
            db.trustedContactDao().deleteContact(id)
            return "Contact removed."
        }
        if (prefs.offlineModeOnly || prefs.accessToken.isBlank()) {
            db.trustedContactDao().updateSyncStatus(id, "delete_pending")
            return "Contact removed locally; admin deletion is pending sync."
        }
        return try {
            val resp = api.deleteEmergencyContact("Bearer ${prefs.accessToken}", clientId)
            if (resp.isSuccessful || resp.code() == 404) {
                db.trustedContactDao().deleteContact(id)
                "Contact removed."
            } else {
                db.trustedContactDao().updateSyncStatus(id, "delete_pending")
                "Contact removed locally; admin deletion is pending sync (HTTP ${resp.code()})."
            }
        } catch (_: Exception) {
            db.trustedContactDao().updateSyncStatus(id, "delete_pending")
            "Contact removed locally; admin deletion is pending sync."
        }
    }

    private suspend fun syncEmergencyContact(contact: TrustedContactEntity): EmergencyContactSaveResult {
        val prefs = prefsFlow.first()
        if (contact.clientContactId.isBlank() || !contact.emergencyConsent) {
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.INVALID,
                "Emergency contact consent or client id is missing.",
            )
        }
        if (prefs.offlineModeOnly || prefs.accessToken.isBlank()) {
            db.trustedContactDao().updateSyncStatus(contact.id, "pending")
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.PENDING,
                "Emergency contact saved locally; admin sync pending until you sign in.",
            )
        }
        val phone = runCatching { KeystoreCryptoManager.decrypt(contact.phoneEncrypted) }.getOrDefault("")
        if (phone.isBlank()) {
            db.trustedContactDao().updateSyncStatus(contact.id, "failed")
            return EmergencyContactSaveResult(
                EmergencyContactSyncState.PENDING,
                "Emergency contact saved locally, but its phone could not be decrypted for admin sync.",
            )
        }
        return try {
            val resp = api.upsertEmergencyContact(
                "Bearer ${prefs.accessToken}",
                contact.clientContactId,
                EmergencyContactUpsertReq(
                    clientContactId = contact.clientContactId,
                    name = contact.name,
                    relationshipLabel = contact.relationshipLabel,
                    phone = phone,
                    preferredLanguage = contact.preferredLanguage,
                    emergencyConsent = contact.emergencyConsent,
                    notifySmsConsent = contact.notifySmsConsent,
                ),
            )
            if (resp.isSuccessful) {
                db.trustedContactDao().updateSyncStatus(contact.id, "synced")
                EmergencyContactSaveResult(
                    EmergencyContactSyncState.SYNCED,
                    "Emergency contact saved and synced to the admin dashboard.",
                )
            } else {
                db.trustedContactDao().updateSyncStatus(contact.id, "failed")
                EmergencyContactSaveResult(
                    EmergencyContactSyncState.PENDING,
                    "Emergency contact saved locally; admin sync failed (HTTP ${resp.code()}).",
                )
            }
        } catch (error: Exception) {
            db.trustedContactDao().updateSyncStatus(contact.id, "failed")
            EmergencyContactSaveResult(
                EmergencyContactSyncState.PENDING,
                "Emergency contact saved locally; admin sync pending (${error.javaClass.simpleName}).",
            )
        }
    }

    suspend fun logContactShare(incidentId: String, contact: TrustedContactEntity, includeLocation: Boolean) {
        db.trustedContactDao().insertShareLog(
            ContactShareLogEntity(
                incidentId = incidentId,
                contactId = contact.id,
                contactName = contact.name,
                includeLocation = includeLocation,
            )
        )
        addTimelineObservation(incidentId, "Shared incident summary with ${contact.name} (consent confirmed)", "contact_shared")
    }

    suspend fun revokeContactShare(shareId: String) {
        db.trustedContactDao().revokeShareLog(shareId)
    }

    suspend fun askAssistant(query: String, language: String, activeIncident: IncidentEntity?): Unit {
        db.chatDao().insertMessage(ChatMessageEntity(role = "user", text = query))
        val prefs = prefsFlow.first()
        val checklist = checklistFlow.first()

        // Try live backend Groq/Gemini + Hybrid RAG first if authenticated
        if (prefs.consentAi && prefs.accessToken.isNotBlank()) {
            try {
                val resp = api.aiChat(
                    "Bearer ${prefs.accessToken}",
                    AiChatReq(
                        query = query,
                        language = language,
                        incidentId = activeIncident?.serverId,
                        includeIncidentContext = activeIncident?.serverId != null,
                    ),
                )
                if (resp.isSuccessful && resp.body() != null) {
                    val b = resp.body()!!
                    val citeText = b.citations.joinToString("\n") {
                        "• ${it.title} (${it.publisher}, Verified ${it.lastVerified}) — ${it.sourceUrl}"
                    }
                    db.chatDao().insertMessage(
                        ChatMessageEntity(
                            role = "assistant",
                            text = b.answer,
                            citationsSummary = citeText,
                            providerUsed = "${b.providerUsed} (${b.modelUsed})",
                            uncertaintyNotice = b.uncertaintyNotice,
                        )
                    )
                    return
                }
            } catch (_: Exception) {
                // Fall back seamlessly to local offline RAG engine
            }
        }

        val local = localEngine.answerOfflineQuery(query, language, activeIncident, checklist)
        val citeText = local.citations.joinToString("\n") {
            "• ${it.title} (${it.publisher}, Verified ${it.lastVerified}) — ${it.sourceUrl}"
        }
        db.chatDao().insertMessage(
            ChatMessageEntity(
                role = "assistant",
                text = local.answer,
                citationsSummary = citeText,
                providerUsed = if (local.grounded) "offline_rag" else "offline_guardrail",
                uncertaintyNotice = local.uncertaintyNotice,
            )
        )
    }

    suspend fun generateReportDraft(incident: IncidentEntity, language: String): String {
        val prefs = prefsFlow.first()
        val checklist = checklistFlow.first()
        if (prefs.accessToken.isNotBlank() && incident.serverId != null) {
            try {
                val resp = api.generateReportDraft(
                    "Bearer ${prefs.accessToken}",
                    ReportDraftReq(incidentId = incident.serverId, language = language),
                )
                if (resp.isSuccessful && resp.body() != null) {
                    val txt = resp.body()!!.draftText
                    db.incidentDao().upsertIncident(incident.copy(reportDraftText = txt, updatedAtMillis = System.currentTimeMillis()))
                    return txt
                }
            } catch (_: Exception) {
                // Fallback locally
            }
        }
        val localDraft = localEngine.buildReportDraft(incident, checklist, language == "bn")
        db.incidentDao().upsertIncident(incident.copy(reportDraftText = localDraft, updatedAtMillis = System.currentTimeMillis()))
        return localDraft
    }

    suspend fun getActionPlan(incident: IncidentEntity?, language: String): LocalActionPlan {
        val prefs = prefsFlow.first()
        val checklist = checklistFlow.first()
        val serverId = incident?.serverId
        if (prefs.consentAi && prefs.accessToken.isNotBlank() && serverId != null) {
            try {
                val resp = api.getActionPlan(
                    "Bearer ${prefs.accessToken}",
                    ActionPlanReq(incidentId = serverId, language = language),
                )
                val body = resp.body()
                if (resp.isSuccessful && body != null) {
                    return LocalActionPlan(
                        headline = body.headline,
                        steps = body.steps.map {
                            LocalActionPlanStep(
                                key = it.key,
                                title = it.title,
                                detail = it.detail,
                                priority = it.priority,
                                timeframe = it.timeframe,
                                completed = it.completed,
                            )
                        },
                        missingInformation = body.missingInformation,
                        disclaimer = body.disclaimer,
                        grounded = body.grounded,
                        provider = "${body.providerUsed} (${body.modelUsed})",
                        offline = false,
                    )
                }
            } catch (_: Exception) {
                // Fall through to the deterministic on-device plan
            }
        }
        return localEngine.buildActionPlan(incident, checklist, language == "bn")
    }

    suspend fun getIncidentDossier(
        incident: IncidentEntity,
        language: String,
        query: String? = null,
    ): IncidentDossier {
        val prefs = prefsFlow.first()
        val checklist = checklistFlow.first()
        val serverId = incident.serverId
        if (prefs.consentAi && prefs.accessToken.isNotBlank() && serverId != null) {
            try {
                val resp = api.buildIncidentDossier(
                    "Bearer ${prefs.accessToken}",
                    IncidentAgentReq(
                        incidentId = serverId,
                        query = query?.trim()?.takeIf { it.isNotBlank() },
                        language = language,
                        includeGuardContext = true,
                    ),
                )
                val body = resp.body()
                if (resp.isSuccessful && body != null) {
                    return IncidentDossier(
                        summary = body.summary,
                        readinessScore = body.readiness.score,
                        readinessLevel = body.readiness.level,
                        missingInformation = body.missingInfo,
                        actions = body.nextActions.map {
                            IncidentDossierAction(
                                key = it.key,
                                title = it.title,
                                detail = it.detail,
                                priority = it.priority,
                                timeframe = it.timeframe,
                                completed = it.completed,
                            )
                        },
                        draft = body.draft,
                        citations = body.citations.map {
                            IncidentDossierCitation(
                                title = it.title,
                                publisher = it.publisher,
                                sourceUrl = it.sourceUrl,
                                lastVerified = it.lastVerified,
                                excerpt = it.excerpt,
                            )
                        },
                        confidence = body.confidence,
                        grounded = body.grounded,
                        usedFallback = body.usedFallback,
                        provider = "${body.providerUsed} (${body.modelUsed})",
                        disclaimer = body.disclaimer,
                        offline = false,
                    )
                }
            } catch (_: Exception) {
                // Fall through to the deterministic on-device dossier
            }
        }
        val bn = language == "bn"
        val eventCount = db.incidentDao().getEventsForIncident(incident.id).size
        val assessment = localEngine.assessIncident(incident, checklist, eventCount, bn)
        val plan = localEngine.buildActionPlan(incident, checklist, bn)
        val draft = localEngine.buildReportDraft(incident, checklist, bn)
        val level = when {
            assessment.readinessScore >= 75 -> "high"
            assessment.readinessScore >= 45 -> "medium"
            else -> "low"
        }
        return IncidentDossier(
            summary = plan.headline,
            readinessScore = assessment.readinessScore,
            readinessLevel = level,
            missingInformation = (assessment.missingInformation + plan.missingInformation).distinct(),
            actions = plan.steps.map {
                IncidentDossierAction(
                    key = it.key,
                    title = it.title,
                    detail = it.detail,
                    priority = it.priority,
                    timeframe = it.timeframe,
                    completed = it.completed,
                )
            },
            draft = draft,
            citations = emptyList(),
            confidence = "low",
            grounded = plan.grounded,
            usedFallback = true,
            provider = "on-device",
            disclaimer = plan.disclaimer,
            offline = true,
        )
    }

    suspend fun pushPendingNow(): String {
        val pending = db.syncOutboxDao().getPendingItems()
        if (pending.isEmpty()) return "All local records are already synchronized."
        val prefs = prefsFlow.first()
        if (prefs.accessToken.isBlank()) {
            return "${pending.size} record(s) saved safely offline. Sign in to sync with Guardian."
        }
        val isoFmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val dtos = pending.map { item ->
            val obj = runCatching { JSONObject(item.payloadJson) }.getOrNull()
            val map = mutableMapOf<String, Any?>()
            if (obj != null) {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    map[key] = toPlainValue(obj.opt(key))
                }
            }
            SyncOutboxItemDto(
                clientEventId = item.clientEventId,
                entityType = item.entityType,
                payload = map,
                originalTimestamp = isoFmt.format(Date(item.originalTimestampMillis)),
            )
        }
        return try {
            val resp = api.syncOutbox("Bearer ${prefs.accessToken}", SyncBatchReq(dtos))
            if (!resp.isSuccessful) {
                return "Sync pending (HTTP ${resp.code()}); records remain safely queued."
            }
            val body = resp.body()
            val doneIds = (body?.processedIds.orEmpty() + body?.deduplicatedIds.orEmpty()).distinct()
            if (doneIds.isNotEmpty()) {
                db.syncOutboxDao().markSynced(doneIds)
            }
            val doneSet = doneIds.toSet()
            fun outboxCid(item: SyncOutboxEntity): String? {
                if (item.entityType != "incident_upsert") return null
                return runCatching {
                    JSONObject(item.payloadJson).optString("client_incident_id").ifBlank { null }
                }.getOrNull()
            }
            val pendingUpsertCids = pending.mapNotNull(::outboxCid).toSet()
            val syncedUpsertCids = pending
                .filter { it.clientEventId in doneSet }
                .mapNotNull(::outboxCid)
                .toSet()
            body?.incidentIdMap.orEmpty().forEach { (cid, serverId) ->
                if (cid !in pendingUpsertCids || cid in syncedUpsertCids) {
                    runCatching { db.incidentDao().markIncidentSynced(cid, serverId) }
                }
            }
            prefsRepo.setLastSync(System.currentTimeMillis())
            "Synced ${doneIds.size} item(s) to the Guardian review desk."
        } catch (_: Exception) {
            "${pending.size} record(s) saved safely offline. They will sync automatically when online."
        }
    }

    private fun toPlainValue(value: Any?): Any? = when (value) {
        is JSONArray -> List(value.length()) { index -> toPlainValue(value.opt(index)) }
        is JSONObject -> buildMap {
            val keys = value.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                put(key, toPlainValue(value.opt(key)))
            }
        }
        else -> value
    }

    suspend fun triggerManualSyncNow(): String {
        val contactSynced = retryPendingEmergencyContactSync()
        val contactRestored = restorePrimaryEmergencyContactFromRemote()
        val pending = db.syncOutboxDao().getPendingItems()
        if (pending.isEmpty()) {
            return if (contactSynced > 0 || contactRestored) {
                "Emergency contact sync completed."
            } else {
                "All local records are already synchronized."
            }
        }
        IncidentSyncWorker.enqueue(context)
        val prefs = prefsFlow.first()
        return if (prefs.accessToken.isBlank()) {
            "${pending.size} record(s) saved safely offline. Sign in to sync with backend."
        } else {
            "Queued ${pending.size} pending item(s) for background sync."
        }
    }

    suspend fun clearChatHistory() = db.chatDao().clearMessages()
}

private fun normalizeLocalPhone(value: String): String? {
    val raw = value.trim()
    if (raw.isBlank()) return null
    val digits = raw.filter(Char::isDigit)
    return when {
        raw.startsWith("+") && digits.length in 8..15 -> "+$digits"
        digits.length == 11 && digits.startsWith("0") -> "+880${digits.drop(1)}"
        digits.length == 10 && digits.startsWith("1") -> "+880$digits"
        digits.length == 13 && digits.startsWith("880") -> "+$digits"
        digits.length in 8..15 -> "+$digits"
        else -> null
    }
}

private fun maskLocalPhone(value: String): String {
    val digits = value.filter(Char::isDigit)
    if (digits.length < 4) return "****"
    return "*".repeat(digits.length - 4) + digits.takeLast(4)
}
