package com.example.data.remote

import android.content.Context
import com.example.data.local.UserPreferencesRepository
import com.example.guard.GuardActivityReporter
import com.example.guard.GuardNotificationHelper
import com.squareup.moshi.Json
import com.squareup.moshi.JsonClass
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import okhttp3.Authenticator
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.Response as OkHttpResponse
import okhttp3.Route
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Response
import retrofit2.Retrofit
import retrofit2.converter.moshi.MoshiConverterFactory
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.Multipart
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Part
import retrofit2.http.Path
import retrofit2.http.Query
import java.util.concurrent.TimeUnit
import com.example.BuildConfig

private class TokenRefreshAuthenticator(private val context: Context) : Authenticator {
    override fun authenticate(route: Route?, response: OkHttpResponse): Request? {
        if (response.priorResponse != null) return null
        if (response.request.url.encodedPath.contains("/auth/")) return null

        val prefs = UserPreferencesRepository(context)
        val session = runBlocking { prefs.prefsFlow.first() }
        if (session.refreshToken.isBlank()) return null

        var refreshCode = 0
        val refreshed = runCatching {
            runBlocking {
                val resp = GuardianApiService.createForRefresh()
                    .refresh(AuthRefreshReq(session.refreshToken))
                refreshCode = resp.code()
                if (resp.isSuccessful) resp.body() else null
            }
        }.getOrNull()

        if (refreshed == null) {
            if (response.code == 401 || response.code == 403) {
                runBlocking { prefs.signOut() }
                GuardActivityReporter.clear(context)
                if (refreshCode == 403) {
                    GuardNotificationHelper.showBlockedNotification(
                        context,
                        "Your account is blocked by an administrator. Guardian local protection continues on this device.",
                    )
                }
            }
            return null
        }

        runBlocking { prefs.updateTokens(refreshed.accessToken, refreshed.refreshToken) }
        return response.request.newBuilder()
            .header("Authorization", "Bearer ${refreshed.accessToken}")
            .build()
    }
}

@JsonClass(generateAdapter = true)
data class AuthRefreshReq(@Json(name = "refresh_token") val refreshToken: String)

@JsonClass(generateAdapter = true)
data class AuthLoginReq(val email: String, val password: String)

@JsonClass(generateAdapter = true)
data class AuthRegisterReq(
    val email: String,
    val password: String,
    @Json(name = "full_name") val fullName: String,
    val phone: String? = null,
    @Json(name = "preferred_language") val preferredLanguage: String = "en",
)

@JsonClass(generateAdapter = true)
data class AuthRes(
    @Json(name = "access_token") val accessToken: String,
    @Json(name = "refresh_token") val refreshToken: String,
    @Json(name = "user_id") val userId: String,
    val email: String,
    @Json(name = "full_name") val fullName: String,
    val role: String,
    @Json(name = "preferred_language") val preferredLanguage: String,
)

@JsonClass(generateAdapter = true)
data class SyncOutboxItemDto(
    @Json(name = "client_event_id") val clientEventId: String,
    @Json(name = "entity_type") val entityType: String,
    val payload: Map<String, Any?>,
    @Json(name = "original_timestamp") val originalTimestamp: String,
)

@JsonClass(generateAdapter = true)
data class SyncBatchReq(val items: List<SyncOutboxItemDto>)

@JsonClass(generateAdapter = true)
data class SyncBatchRes(
    @Json(name = "processed_ids") val processedIds: List<String>,
    @Json(name = "deduplicated_ids") val deduplicatedIds: List<String>,
    @Json(name = "incident_id_map") val incidentIdMap: Map<String, String> = emptyMap(),
)

@JsonClass(generateAdapter = true)
data class EmergencyContactUpsertReq(
    @Json(name = "client_contact_id") val clientContactId: String,
    val name: String,
    @Json(name = "relationship_label") val relationshipLabel: String,
    val phone: String,
    @Json(name = "preferred_language") val preferredLanguage: String = "en",
    @Json(name = "emergency_consent") val emergencyConsent: Boolean,
    @Json(name = "notify_sms_consent") val notifySmsConsent: Boolean = true,
)

@JsonClass(generateAdapter = true)
data class EmergencyContactRes(
    val id: String,
    val name: String,
    @Json(name = "relationship_label") val relationshipLabel: String,
    @Json(name = "phone_masked") val phoneMasked: String,
    val phone: String? = null,
    @Json(name = "client_contact_id") val clientContactId: String? = null,
    @Json(name = "is_primary_emergency") val isPrimaryEmergency: Boolean = false,
    @Json(name = "emergency_consent") val emergencyConsent: Boolean = false,
    @Json(name = "preferred_language") val preferredLanguage: String = "en",
    @Json(name = "is_verified") val isVerified: Boolean = false,
    @Json(name = "notify_sms_consent") val notifySmsConsent: Boolean = false,
    @Json(name = "created_at") val createdAt: String? = null,
)

@JsonClass(generateAdapter = true)
data class GuardHeartbeatReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String,
    val label: String,
    val manufacturer: String?,
    val brand: String?,
    val model: String?,
    @Json(name = "android_version") val androidVersion: String?,
    @Json(name = "app_version") val appVersion: String?,
    @Json(name = "security_patch") val securityPatch: String?,
    @Json(name = "secure_lock") val secureLock: Boolean,
    @Json(name = "device_admin") val deviceAdmin: Boolean,
    @Json(name = "accessibility_enabled") val accessibilityEnabled: Boolean,
    @Json(name = "overlay_enabled") val overlayEnabled: Boolean,
    @Json(name = "notification_listener") val notificationListener: Boolean,
    val armed: Boolean,
    @Json(name = "lockdown_active") val lockdownActive: Boolean,
    @Json(name = "protection_service_running") val protectionServiceRunning: Boolean,
    @Json(name = "sim_state") val simState: String?,
    @Json(name = "battery_percent") val batteryPercent: Int?,
    @Json(name = "network_type") val networkType: String?,
    @Json(name = "location_sharing") val locationSharing: Boolean = false,
)

@JsonClass(generateAdapter = true)
data class GuardLocationPingReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String,
    val latitude: Double,
    val longitude: Double,
    @Json(name = "accuracy_meters") val accuracyMeters: Double?,
    val source: String,
    @Json(name = "captured_at") val capturedAt: String? = null,
)

@JsonClass(generateAdapter = true)
data class GuardEventDto(
    @Json(name = "client_event_id") val clientEventId: String,
    @Json(name = "event_type") val eventType: String,
    val severity: String,
    val source: String?,
    val note: String,
    @Json(name = "incident_id") val incidentId: String?,
    val latitude: Double?,
    val longitude: Double?,
    val metadata: Map<String, Any?>,
    @Json(name = "occurred_at") val occurredAt: String,
)

@JsonClass(generateAdapter = true)
data class GuardEventBatchReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String,
    val events: List<GuardEventDto>,
)

@JsonClass(generateAdapter = true)
data class GuardCommandDto(
    val id: String,
    val command: String,
    val payload: Map<String, Any?>,
    @Json(name = "requested_at") val requestedAt: String,
    @Json(name = "expires_at") val expiresAt: String?,
)

@JsonClass(generateAdapter = true)
data class GuardCommandsRes(
    @Json(name = "device_id") val deviceId: String,
    val commands: List<GuardCommandDto>,
)

@JsonClass(generateAdapter = true)
data class GuardCommandAckReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String,
    val status: String,
    val result: String?,
    val error: String?,
)

@JsonClass(generateAdapter = true)
data class AppReleaseDto(
    @Json(name = "version_code") val versionCode: Int,
    @Json(name = "version_name") val versionName: String,
    @Json(name = "apk_url") val apkUrl: String,
    val sha256: String? = null,
    @Json(name = "size_bytes") val sizeBytes: Long? = null,
    @Json(name = "release_notes") val releaseNotes: String = "",
    @Json(name = "published_at") val publishedAt: String? = null,
)

@JsonClass(generateAdapter = true)
data class AppVersionRes(
    val platform: String = "android",
    @Json(name = "current_version_code") val currentVersionCode: Int = 0,
    @Json(name = "update_available") val updateAvailable: Boolean = false,
    @Json(name = "force_update") val forceUpdate: Boolean = false,
    @Json(name = "min_supported_version_code") val minSupportedVersionCode: Int? = null,
    val latest: AppReleaseDto? = null,
    val message: String? = null,
)

@JsonClass(generateAdapter = true)
data class AppConfigRes(
    @Json(name = "admin_messages_enabled") val adminMessagesEnabled: Boolean = true,
    @Json(name = "photo_capture_default") val photoCaptureDefault: Boolean = true,
    @Json(name = "command_poll_minutes") val commandPollMinutes: Int = 15,
    @Json(name = "maintenance_banner") val maintenanceBanner: String = "",
    @Json(name = "force_update_message") val forceUpdateMessage: String = "",
)

@JsonClass(generateAdapter = true)
data class PushTokenReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String,
    @Json(name = "fcm_token") val fcmToken: String,
)

@JsonClass(generateAdapter = true)
data class NotificationDto(
    val id: String,
    val title: String,
    val body: String,
    val kind: String? = null,
    val data: Map<String, String> = emptyMap(),
    @Json(name = "is_read") val isRead: Boolean = false,
    @Json(name = "target_device_id") val targetDeviceId: String? = null,
    @Json(name = "sent_at") val sentAt: String? = null,
    @Json(name = "created_at") val createdAt: String? = null,
)

@JsonClass(generateAdapter = true)
data class NotificationsRes(
    val notifications: List<NotificationDto> = emptyList(),
    @Json(name = "server_time") val serverTime: String? = null,
)

@JsonClass(generateAdapter = true)
data class AppActivityEventDto(
    @Json(name = "client_event_id") val clientEventId: String,
    @Json(name = "event_type") val eventType: String,
    val screen: String? = null,
    @Json(name = "duration_seconds") val durationSeconds: Int? = null,
    val metadata: Map<String, String> = emptyMap(),
    @Json(name = "occurred_at") val occurredAt: String,
)

@JsonClass(generateAdapter = true)
data class AppActivityBatchReq(
    @Json(name = "device_fingerprint") val deviceFingerprint: String? = null,
    val events: List<AppActivityEventDto>,
)

@JsonClass(generateAdapter = true)
data class AppActivityRes(
    val accepted: Int = 0,
    val duplicates: Int = 0,
    val rejected: Int = 0,
)

@JsonClass(generateAdapter = true)
data class GuardCaptureUploadRes(
    @Json(name = "session_id") val sessionId: String? = null,
    @Json(name = "view_url") val viewUrl: String? = null,
    @Json(name = "expires_at") val expiresAt: String? = null,
    @Json(name = "media_count") val mediaCount: Int = 0,
)

@JsonClass(generateAdapter = true)
data class GuardDeviceLogDto(
    @Json(name = "client_log_id") val clientLogId: String,
    val level: String,
    val tag: String,
    val message: String,
    val metadata: Map<String, String> = emptyMap(),
    @Json(name = "occurred_at") val occurredAt: String,
)

@JsonClass(generateAdapter = true)
data class GuardDeviceLogBatchReq(
    @Json(name = "device_id") val deviceId: String,
    @Json(name = "device_label") val deviceLabel: String,
    @Json(name = "tester_name") val testerName: String?,
    @Json(name = "session_id") val sessionId: String,
    @Json(name = "app_version") val appVersion: String?,
    @Json(name = "android_version") val androidVersion: String?,
    val logs: List<GuardDeviceLogDto>,
)

@JsonClass(generateAdapter = true)
data class GuardDeviceLogIngestRes(
    val accepted: Int = 0,
    @Json(name = "stored_file") val storedFile: String? = null,
)

@JsonClass(generateAdapter = true)
data class AiChatReq(
    val query: String,
    val language: String = "auto",
    @Json(name = "incident_id") val incidentId: String? = null,
    @Json(name = "include_incident_context") val includeIncidentContext: Boolean = false,
)

@JsonClass(generateAdapter = true)
data class CitationDto(
    @Json(name = "doc_id") val docId: String,
    val title: String,
    val publisher: String,
    @Json(name = "source_url") val sourceUrl: String,
    @Json(name = "last_verified") val lastVerified: String,
    val score: Double,
    val excerpt: String,
)

@JsonClass(generateAdapter = true)
data class AiChatRes(
    val answer: String,
    val language: String,
    @Json(name = "provider_used") val providerUsed: String,
    @Json(name = "model_used") val modelUsed: String,
    @Json(name = "used_fallback") val usedFallback: Boolean,
    val grounded: Boolean,
    val citations: List<CitationDto>,
    @Json(name = "uncertainty_notice") val uncertaintyNotice: String? = null,
)

@JsonClass(generateAdapter = true)
data class ActionPlanReq(
    @Json(name = "incident_id") val incidentId: String? = null,
    val language: String = "en",
    val query: String? = null,
)

@JsonClass(generateAdapter = true)
data class ActionPlanStepDto(
    val key: String,
    val title: String,
    val detail: String,
    val priority: String,
    val timeframe: String,
    val completed: Boolean = false,
)

@JsonClass(generateAdapter = true)
data class ActionPlanRes(
    val headline: String,
    val steps: List<ActionPlanStepDto>,
    val language: String,
    @Json(name = "provider_used") val providerUsed: String,
    @Json(name = "model_used") val modelUsed: String,
    @Json(name = "used_fallback") val usedFallback: Boolean,
    val grounded: Boolean,
    val citations: List<CitationDto>,
    @Json(name = "missing_information") val missingInformation: List<String>,
    val disclaimer: String,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentReq(
    @Json(name = "incident_id") val incidentId: String,
    val query: String? = null,
    val language: String = "auto",
    @Json(name = "include_guard_context") val includeGuardContext: Boolean = true,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentTimelineDto(
    val timestamp: String,
    @Json(name = "event_type") val eventType: String,
    val note: String,
    @Json(name = "actor_role") val actorRole: String,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentRuleTraceDto(
    val rule: String,
    val passed: Boolean,
    val weight: Int,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentReadinessDto(
    val score: Int,
    val level: String,
    val observed: List<String>,
    val missing: List<String>,
    @Json(name = "rule_trace") val ruleTrace: List<IncidentAgentRuleTraceDto>,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentActionDto(
    val key: String,
    val title: String,
    val detail: String,
    val priority: String,
    val timeframe: String,
    val completed: Boolean = false,
    @Json(name = "requires_confirmation") val requiresConfirmation: Boolean = true,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentToolTraceDto(
    val tool: String,
    val status: String,
    val detail: String? = null,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentGuardEventDto(
    @Json(name = "event_type") val eventType: String,
    val severity: String,
    val note: String,
    val source: String? = null,
    @Json(name = "occurred_at") val occurredAt: String? = null,
)

@JsonClass(generateAdapter = true)
data class IncidentAgentGuardContextDto(
    @Json(name = "device_id") val deviceId: String,
    val label: String,
    val armed: Boolean,
    @Json(name = "lockdown_active") val lockdownActive: Boolean,
    @Json(name = "sim_state") val simState: String? = null,
    @Json(name = "battery_percent") val batteryPercent: Int? = null,
    @Json(name = "network_type") val networkType: String? = null,
    @Json(name = "last_seen_at") val lastSeenAt: String? = null,
    @Json(name = "location_sharing") val locationSharing: Boolean,
    @Json(name = "location_age_seconds") val locationAgeSeconds: Int? = null,
    @Json(name = "latest_events") val latestEvents: List<IncidentAgentGuardEventDto> = emptyList(),
)

@JsonClass(generateAdapter = true)
data class IncidentAgentRes(
    @Json(name = "incident_id") val incidentId: String,
    val language: String,
    val summary: String,
    val timeline: List<IncidentAgentTimelineDto>,
    val readiness: IncidentAgentReadinessDto,
    @Json(name = "missing_info") val missingInfo: List<String>,
    @Json(name = "next_actions") val nextActions: List<IncidentAgentActionDto>,
    val draft: String,
    val citations: List<CitationDto>,
    @Json(name = "tool_trace") val toolTrace: List<IncidentAgentToolTraceDto>,
    val confidence: String,
    @Json(name = "requires_confirmation") val requiresConfirmation: Boolean,
    val grounded: Boolean,
    @Json(name = "used_fallback") val usedFallback: Boolean,
    @Json(name = "provider_used") val providerUsed: String,
    @Json(name = "model_used") val modelUsed: String,
    @Json(name = "guard_context") val guardContext: IncidentAgentGuardContextDto? = null,
    val disclaimer: String,
    @Json(name = "generated_at") val generatedAt: String,
)

@JsonClass(generateAdapter = true)
data class ReportDraftReq(
    @Json(name = "incident_id") val incidentId: String,
    val language: String = "en",
)

@JsonClass(generateAdapter = true)
data class ReportDraftRes(
    val id: String,
    @Json(name = "incident_id") val incidentId: String,
    @Json(name = "is_official_gd") val isOfficialGd: Boolean,
    val disclaimer: String,
    @Json(name = "draft_text") val draftText: String,
    @Json(name = "missing_information") val missingInformation: List<String>,
    @Json(name = "provider_used") val providerUsed: String,
)

interface GuardianApiService {
    @POST("api/v1/auth/login")
    suspend fun login(@Body req: AuthLoginReq): Response<AuthRes>

    @POST("api/v1/auth/register")
    suspend fun register(@Body req: AuthRegisterReq): Response<AuthRes>

    @POST("api/v1/auth/refresh")
    suspend fun refresh(@Body req: AuthRefreshReq): Response<AuthRes>

    @POST("api/v1/sync/outbox")
    suspend fun syncOutbox(
        @Header("Authorization") bearer: String,
        @Body req: SyncBatchReq,
    ): Response<SyncBatchRes>

    @GET("api/v1/contacts")
    suspend fun listEmergencyContacts(
        @Header("Authorization") bearer: String,
    ): Response<List<EmergencyContactRes>>

    @PUT("api/v1/contacts/{clientContactId}")
    suspend fun upsertEmergencyContact(
        @Header("Authorization") bearer: String,
        @Path("clientContactId") clientContactId: String,
        @Body req: EmergencyContactUpsertReq,
    ): Response<EmergencyContactRes>

    @DELETE("api/v1/contacts/client/{clientContactId}")
    suspend fun deleteEmergencyContact(
        @Header("Authorization") bearer: String,
        @Path("clientContactId") clientContactId: String,
    ): Response<Map<String, Any?>>

    @POST("api/v1/ai/chat")
    suspend fun aiChat(
        @Header("Authorization") bearer: String,
        @Body req: AiChatReq,
    ): Response<AiChatRes>

    @POST("api/v1/ai/summarise")
    suspend fun summariseIncident(
        @Header("Authorization") bearer: String,
        @Query("incident_id") incidentId: String,
    ): Response<Map<String, Any>>

    @POST("api/v1/ai/report-draft")
    suspend fun generateReportDraft(
        @Header("Authorization") bearer: String,
        @Body req: ReportDraftReq,
    ): Response<ReportDraftRes>

    @POST("api/v1/ai/action-plan")
    suspend fun getActionPlan(
        @Header("Authorization") bearer: String,
        @Body req: ActionPlanReq,
    ): Response<ActionPlanRes>

    @POST("api/v1/ai/incident-agent")
    suspend fun buildIncidentDossier(
        @Header("Authorization") bearer: String,
        @Body req: IncidentAgentReq,
    ): Response<IncidentAgentRes>

    @GET("api/v1/resources")
    suspend fun getResources(): Response<List<Map<String, Any>>>

    @POST("api/v1/guard/devices/heartbeat")
    suspend fun sendGuardHeartbeat(
        @Header("Authorization") bearer: String,
        @Body req: GuardHeartbeatReq,
    ): Response<Map<String, Any>>

    @POST("api/v1/guard/location")
    suspend fun sendGuardLocation(
        @Header("Authorization") bearer: String,
        @Body req: GuardLocationPingReq,
    ): Response<Map<String, Any>>

    @POST("api/v1/guard/events")
    suspend fun sendGuardEvents(
        @Header("Authorization") bearer: String,
        @Body req: GuardEventBatchReq,
    ): Response<Map<String, Any>>

    @POST("api/v1/diagnostics/logs")
    suspend fun sendDeviceLogs(
        @Header("X-Guard-Log-Key") key: String,
        @Body req: GuardDeviceLogBatchReq,
    ): Response<GuardDeviceLogIngestRes>

    @GET("api/v1/guard/commands/pending")
    suspend fun getGuardCommands(
        @Header("Authorization") bearer: String,
        @Query("device_fingerprint") deviceFingerprint: String,
    ): Response<GuardCommandsRes>

    @POST("api/v1/guard/commands/{commandId}/ack")
    suspend fun acknowledgeGuardCommand(
        @Header("Authorization") bearer: String,
        @Path("commandId") commandId: String,
        @Body req: GuardCommandAckReq,
    ): Response<Map<String, Any>>

    @GET("api/v1/app/version")
    suspend fun getAppVersion(
        @Query("platform") platform: String = "android",
        @Query("version_code") versionCode: Int,
    ): Response<AppVersionRes>

    @GET("api/v1/app/config")
    suspend fun getAppConfig(): Response<AppConfigRes>

    @POST("api/v1/guard/push-token")
    suspend fun registerPushToken(
        @Header("Authorization") bearer: String,
        @Body req: PushTokenReq,
    ): Response<Map<String, Any>>

    @DELETE("api/v1/guard/push-token")
    suspend fun clearPushToken(
        @Header("Authorization") bearer: String,
        @Query("device_fingerprint") deviceFingerprint: String,
    ): Response<Map<String, Any>>

    @GET("api/v1/notifications")
    suspend fun getNotifications(
        @Header("Authorization") bearer: String,
        @Query("unread_only") unreadOnly: Boolean = true,
        @Query("limit") limit: Int = 20,
    ): Response<NotificationsRes>

    @POST("api/v1/notifications/{notificationId}/read")
    suspend fun markNotificationRead(
        @Header("Authorization") bearer: String,
        @Path("notificationId") notificationId: String,
    ): Response<Map<String, Any>>

    @POST("api/v1/app/activity")
    suspend fun sendAppActivity(
        @Header("Authorization") bearer: String,
        @Body req: AppActivityBatchReq,
    ): Response<AppActivityRes>

    @Multipart
    @POST("api/v1/guard/media/sessions")
    suspend fun uploadGuardCapture(
        @Header("Authorization") bearer: String,
        @Part("incident_id") incidentId: RequestBody,
        @Part("device_fingerprint") deviceFingerprint: RequestBody,
        @Part("captured_at") capturedAt: RequestBody,
        @Part rear: MultipartBody.Part?,
        @Part front: MultipartBody.Part?,
    ): Response<GuardCaptureUploadRes>

    companion object {
        fun create(context: Context): GuardianApiService = build(context.applicationContext)

        internal fun createForRefresh(): GuardianApiService = build(null)

        private fun build(context: Context?): GuardianApiService {
            val logging = HttpLoggingInterceptor().apply {
                level = HttpLoggingInterceptor.Level.BASIC
            }
            val clientBuilder = OkHttpClient.Builder()
                .connectTimeout(30, TimeUnit.SECONDS)
                .readTimeout(60, TimeUnit.SECONDS)
                .writeTimeout(30, TimeUnit.SECONDS)
                .callTimeout(90, TimeUnit.SECONDS)
                .addInterceptor(logging)
            if (context != null) {
                clientBuilder.authenticator(TokenRefreshAuthenticator(context))
            }
            val client = clientBuilder.build()
            val moshi = com.squareup.moshi.Moshi.Builder()
                .addLast(com.squareup.moshi.kotlin.reflect.KotlinJsonAdapterFactory())
                .build()
            val baseUrl = if (BuildConfig.BACKEND_BASE_URL.endsWith("/")) {
                BuildConfig.BACKEND_BASE_URL
            } else {
                "${BuildConfig.BACKEND_BASE_URL}/"
            }
            return Retrofit.Builder()
                .baseUrl(baseUrl)
                .client(client)
                .addConverterFactory(MoshiConverterFactory.create(moshi))
                .build()
                .create(GuardianApiService::class.java)
        }
    }
}
