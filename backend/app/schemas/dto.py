from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, EmailStr, Field

IncidentStatus = Literal[
    "draft",
    "active",
    "submitted_for_review",
    "under_review",
    "additional_info_requested",
    "approved",
    "closed",
    "cancelled",
]

IncidentCategory = Literal[
    "lost_phone",
    "suspected_theft",
    "snatching",
    "sim_compromise",
    "account_compromise",
]

VALID_INCIDENT_TRANSITIONS: dict[str, set[str]] = {
    "draft": {"active", "submitted_for_review", "cancelled"},
    "active": {"submitted_for_review", "closed", "cancelled"},
    "submitted_for_review": {"under_review", "additional_info_requested", "cancelled"},
    "under_review": {"additional_info_requested", "approved", "closed"},
    "additional_info_requested": {"submitted_for_review", "under_review", "cancelled"},
    "approved": {"closed"},
    "closed": set(),
    "cancelled": set(),
}


DeviceLogLevel = Literal["debug", "info", "warn", "error"]


class DeviceLogInput(BaseModel):
    client_log_id: str = Field(min_length=1, max_length=64)
    level: DeviceLogLevel = "info"
    tag: str = Field(default="app", max_length=80)
    message: str = Field(default="", max_length=4000)
    metadata: dict[str, str] = Field(default_factory=dict)
    occurred_at: Optional[datetime] = None


class DeviceLogBatchInput(BaseModel):
    device_id: str = Field(min_length=1, max_length=96)
    device_label: Optional[str] = Field(default=None, max_length=120)
    tester_name: Optional[str] = Field(default=None, max_length=80)
    session_id: Optional[str] = Field(default=None, max_length=64)
    app_version: Optional[str] = Field(default=None, max_length=32)
    android_version: Optional[str] = Field(default=None, max_length=64)
    logs: list[DeviceLogInput] = Field(min_length=1, max_length=300)


class DeviceLogIngestResponse(BaseModel):
    accepted: int
    duplicates: int = 0
    stored_file: Optional[str] = None


class DeviceLogResponse(BaseModel):
    id: str
    device_id: str
    device_label: Optional[str]
    tester_name: Optional[str]
    session_id: Optional[str]
    app_version: Optional[str]
    android_version: Optional[str]
    level: str
    tag: str
    message: str
    metadata: dict[str, Any]
    occurred_at: datetime
    received_at: datetime


class DeviceLogListResponse(BaseModel):
    logs: list[DeviceLogResponse]
    server_time: datetime


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=2, max_length=160)
    phone: Optional[str] = Field(default=None, max_length=32)
    preferred_language: Literal["en", "bn"] = "en"


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: str


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class AuthResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    user_id: str
    email: str
    full_name: str
    role: str
    preferred_language: str


class UserProfileResponse(BaseModel):
    user_id: str
    email: str
    phone: Optional[str]
    role: str
    full_name: str
    preferred_language: str
    district: Optional[str]
    consent_location_capture: bool
    consent_ai_processing: bool
    notify_push: bool
    notify_sync_alerts: bool


class UserProfileUpdate(BaseModel):
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=160)
    phone: Optional[str] = Field(default=None, max_length=32)
    preferred_language: Optional[Literal["en", "bn"]] = None
    district: Optional[str] = Field(default=None, max_length=100)
    consent_location_capture: Optional[bool] = None
    consent_ai_processing: Optional[bool] = None
    notify_push: Optional[bool] = None
    notify_sync_alerts: Optional[bool] = None


class DeviceCreate(BaseModel):
    brand: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=120)
    color: Optional[str] = Field(default=None, max_length=60)
    os_type: Literal["android", "ios", "other"] = "android"
    imei: Optional[str] = Field(default=None, max_length=24)
    sim_operator: Optional[str] = Field(default=None, max_length=64)
    is_primary: bool = True


class DeviceResponse(BaseModel):
    id: str
    brand: str
    model: str
    color: Optional[str]
    os_type: str
    imei_masked: Optional[str]
    sim_operator: Optional[str]
    is_primary: bool
    created_at: datetime


class IncidentLocationInput(BaseModel):
    location_label: Optional[str] = Field(default=None, max_length=255)
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    accuracy_meters: Optional[float] = Field(default=None, ge=0.0)
    consent_granted: bool = False


class IncidentCreate(BaseModel):
    client_incident_id: Optional[str] = Field(default=None, max_length=64)
    category: IncidentCategory
    status: Literal["draft", "active"] = "active"
    title: str = Field(min_length=3, max_length=200)
    description: str = Field(default="", max_length=5000)
    occurred_at: Optional[datetime] = None
    device_id: Optional[str] = None
    device_brand: Optional[str] = Field(default=None, max_length=80)
    device_model: Optional[str] = Field(default=None, max_length=120)
    imei: Optional[str] = Field(default=None, max_length=24)
    location: Optional[IncidentLocationInput] = None


class IncidentUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=3, max_length=200)
    description: Optional[str] = Field(default=None, max_length=5000)
    status: Optional[IncidentStatus] = None
    device_brand: Optional[str] = Field(default=None, max_length=80)
    device_model: Optional[str] = Field(default=None, max_length=120)
    imei: Optional[str] = Field(default=None, max_length=24)
    location_label: Optional[str] = Field(default=None, max_length=255)


class IncidentEventCreate(BaseModel):
    client_event_id: Optional[str] = Field(default=None, max_length=64)
    event_type: str = Field(min_length=2, max_length=48)
    note: str = Field(min_length=1, max_length=2000)
    event_timestamp: Optional[datetime] = None


class IncidentEventResponse(BaseModel):
    id: str
    event_type: str
    note: str
    actor_role: str
    event_timestamp: datetime


class IncidentResponse(BaseModel):
    id: str
    user_id: str
    client_incident_id: Optional[str]
    category: str
    status: str
    title: str
    description: str
    occurred_at: datetime
    device_brand: Optional[str]
    device_model: Optional[str]
    imei_masked: Optional[str]
    location_label: Optional[str]
    location_accuracy_meters: Optional[float]
    ai_summary: Optional[str]
    missing_fields: list[str]
    review_status: str
    reviewer_notes: Optional[str]
    created_at: datetime
    updated_at: datetime
    events: list[IncidentEventResponse] = []


class SyncOutboxItem(BaseModel):
    client_event_id: str = Field(min_length=4, max_length=64)
    entity_type: Literal[
        "incident_upsert",
        "incident_event",
        "checklist_toggle",
        "incident_case_file",
    ]
    payload: dict[str, Any]
    original_timestamp: datetime


class SyncBatchRequest(BaseModel):
    items: list[SyncOutboxItem]


class SyncBatchResponse(BaseModel):
    processed_ids: list[str]
    deduplicated_ids: list[str]
    failed: list[dict[str, str]]
    # Maps a client-generated incident id to the server incident id so the
    # offline-first client can reconcile its local row after a successful sync.
    incident_id_map: dict[str, str] = Field(default_factory=dict)


class ChecklistItemResponse(BaseModel):
    id: str
    category: str
    sort_order: int
    title: str
    what_to_do: str
    why_it_matters: str
    official_url: Optional[str]
    is_completed: bool
    completed_at: Optional[datetime]
    notes: Optional[str]


class ChecklistItemUpdate(BaseModel):
    is_completed: Optional[bool] = None
    notes: Optional[str] = Field(default=None, max_length=1000)


class TrustedContactCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    relationship_label: str = Field(default="Family", max_length=60)
    phone: str = Field(min_length=6, max_length=32)
    notify_sms_consent: bool = False


class TrustedContactResponse(BaseModel):
    id: str
    name: str
    relationship_label: str
    phone_masked: str
    phone: Optional[str] = None
    client_contact_id: Optional[str] = None
    is_primary_emergency: bool = False
    emergency_consent: bool = False
    preferred_language: Literal["en", "bn"] = "en"
    is_verified: bool
    notify_sms_consent: bool
    created_at: datetime


class EmergencyContactUpsert(BaseModel):
    client_contact_id: str = Field(min_length=8, max_length=64)
    name: str = Field(min_length=2, max_length=120)
    relationship_label: str = Field(default="Family", max_length=60)
    phone: str = Field(min_length=6, max_length=32)
    preferred_language: Literal["en", "bn"] = "en"
    emergency_consent: bool
    notify_sms_consent: bool = True


class EmergencyContactAlertResponse(BaseModel):
    id: str
    incident_id: str
    contact_id: str
    status: str
    provider: str
    to_masked: Optional[str] = None
    voice_call_sid: Optional[str] = None
    sms_message_sid: Optional[str] = None
    link_expires_at: Optional[datetime] = None
    download_count: int = 0
    last_downloaded_at: Optional[datetime] = None
    error_code: Optional[str] = None
    error_detail: Optional[str] = None
    triggered_by_role: str
    created_at: datetime
    updated_at: datetime


class EmergencyContactSummary(BaseModel):
    id: str
    name: str
    relationship_label: str
    phone_masked: str
    preferred_language: Literal["en", "bn"] = "en"
    emergency_consent: bool
    is_primary_emergency: bool
    alert: Optional[EmergencyContactAlertResponse] = None


class EmergencyContactCallIntentResponse(BaseModel):
    contact_id: str
    incident_id: Optional[str] = None
    device_id: Optional[str] = None
    name: str
    phone_e164: str
    preferred_language: Literal["en", "bn"] = "en"
    alert_status: Optional[str] = None
    audit_recorded: bool = True


class ContactShareCreate(BaseModel):
    incident_id: str
    contact_id: str
    consent_confirmed: bool
    include_location: bool = False


class AIChatRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    language: Literal["en", "bn", "auto"] = "auto"
    incident_id: Optional[str] = None
    include_incident_context: bool = False


class CitationItem(BaseModel):
    doc_id: str
    title: str
    publisher: str
    source_url: str
    last_verified: str
    score: float
    excerpt: str


class AIChatResponse(BaseModel):
    answer: str
    language: str
    provider_used: str
    model_used: str
    used_fallback: bool
    grounded: bool
    citations: list[CitationItem]
    uncertainty_notice: Optional[str] = None


class ClaimVerificationRequest(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


class VerifiedClaim(BaseModel):
    claim: str
    entities: list[str]


class UnsupportedClaim(BaseModel):
    claim: str
    entities: list[str]
    reason: str


class ClaimVerificationResponse(BaseModel):
    verified_claims: list[VerifiedClaim]
    unsupported_claims: list[UnsupportedClaim]
    citations_used: list[CitationItem]
    coverage: float
    checked_entities: int
    disclaimer: str


class AIActionPlanRequest(BaseModel):
    incident_id: Optional[str] = None
    language: Literal["en", "bn"] = "en"
    query: Optional[str] = Field(default=None, max_length=500)


class ActionPlanStep(BaseModel):
    key: str
    title: str
    detail: str
    priority: Literal["critical", "high", "medium"]
    timeframe: str
    completed: bool = False


class AIActionPlanResponse(BaseModel):
    headline: str
    steps: list[ActionPlanStep]
    language: str
    provider_used: str
    model_used: str
    used_fallback: bool
    grounded: bool
    citations: list[CitationItem]
    missing_information: list[str]
    disclaimer: str
    generated_at: datetime


class IncidentAgentRequest(BaseModel):
    incident_id: str = Field(min_length=1)
    query: Optional[str] = Field(default=None, max_length=500)
    language: Literal["en", "bn", "auto"] = "auto"
    include_guard_context: bool = True


class IncidentAgentTimelineItem(BaseModel):
    timestamp: datetime
    event_type: str
    note: str
    actor_role: str = "user"


class IncidentAgentReadiness(BaseModel):
    score: int
    level: Literal["low", "medium", "high"]
    observed: list[str]
    missing: list[str]
    rule_trace: list[dict[str, Any]]


class IncidentAgentAction(BaseModel):
    key: str
    title: str
    detail: str
    priority: Literal["critical", "high", "medium"]
    timeframe: str
    completed: bool = False
    requires_confirmation: bool = True


class IncidentAgentGuardContext(BaseModel):
    device_id: str
    label: str
    armed: bool
    lockdown_active: bool
    sim_state: Optional[str] = None
    battery_percent: Optional[int] = None
    network_type: Optional[str] = None
    last_seen_at: Optional[datetime] = None
    location_sharing: bool
    location_age_seconds: Optional[int] = None
    latest_events: list[dict[str, Any]] = Field(default_factory=list)


class IncidentAgentToolTrace(BaseModel):
    tool: str
    status: str
    detail: Optional[str] = None


class IncidentAgentResponse(BaseModel):
    incident_id: str
    language: str
    summary: str
    timeline: list[IncidentAgentTimelineItem]
    readiness: IncidentAgentReadiness
    missing_info: list[str]
    next_actions: list[IncidentAgentAction]
    draft: str
    citations: list[CitationItem]
    tool_trace: list[IncidentAgentToolTrace]
    confidence: Literal["low", "medium", "high"]
    requires_confirmation: bool = True
    grounded: bool
    used_fallback: bool
    provider_used: str
    model_used: str
    guard_context: Optional[IncidentAgentGuardContext] = None
    disclaimer: str
    generated_at: datetime


class EmergencyBriefAction(BaseModel):
    key: str
    title: str
    detail: str
    priority: Literal["critical", "high", "medium"]
    timeframe: str
    requires_confirmation: bool = True


class EmergencyBriefEvidence(BaseModel):
    label: str
    value: str


class EmergencyBriefFreshness(BaseModel):
    events_age_seconds: Optional[int] = None
    location_age_seconds: Optional[int] = None
    device_seen_age_seconds: Optional[int] = None
    case_file_age_seconds: Optional[int] = None


class EmergencyBriefResponse(BaseModel):
    incident_id: Optional[str] = None
    device_id: Optional[str] = None
    device_label: Optional[str] = None
    severity: Literal["low", "medium", "high", "critical"]
    confidence: Literal["low", "medium", "high"]
    summary: str
    bullets: list[str]
    missing_information: list[str]
    recommended_actions: list[EmergencyBriefAction]
    evidence: list[EmergencyBriefEvidence]
    sources: list[CitationItem]
    data_freshness: EmergencyBriefFreshness
    used_fallback: bool
    summary_cached: bool = False
    provider_used: str
    model_used: str
    grounded: bool
    generated_at: datetime
    disclaimer: str
    emergency_contact: Optional[EmergencyContactSummary] = None


class AIExtractRequest(BaseModel):
    narrative: str = Field(min_length=3, max_length=5000)
    language: Literal["en", "bn", "auto"] = "auto"


class ReportDraftRequest(BaseModel):
    incident_id: str
    language: Literal["en", "bn"] = "en"
    user_confirmed_fields: Optional[dict[str, Any]] = None


class ReportDraftResponse(BaseModel):
    id: str
    incident_id: str
    is_official_gd: bool = False
    disclaimer: str
    structured_payload: dict[str, Any]
    draft_text: str
    missing_information: list[str]
    provider_used: str
    created_at: datetime


class AdminReviewRequest(BaseModel):
    decision: Literal[
        "under_review",
        "additional_info_requested",
        "approved",
        "closed",
    ]
    notes: str = Field(min_length=3, max_length=2000)


class RoleUpdateRequest(BaseModel):
    role: Literal["user", "reviewer", "admin"]
    is_active: Optional[bool] = None


class KnowledgeDocCreate(BaseModel):
    id: str = Field(min_length=3, max_length=64)
    title: str = Field(min_length=3, max_length=255)
    publisher: str = Field(min_length=2, max_length=160)
    source_url: str = Field(min_length=8, max_length=512)
    last_verified: str = Field(min_length=8, max_length=32)
    language: Literal["en", "bn", "bilingual"] = "bilingual"
    jurisdiction: str = "BD"
    content: str = Field(min_length=20)


class GuardHeartbeatRequest(BaseModel):
    device_fingerprint: str = Field(min_length=8, max_length=96)
    label: str = Field(default="Android device", max_length=120)
    manufacturer: Optional[str] = Field(default=None, max_length=80)
    brand: Optional[str] = Field(default=None, max_length=80)
    model: Optional[str] = Field(default=None, max_length=120)
    android_version: Optional[str] = Field(default=None, max_length=32)
    app_version: Optional[str] = Field(default=None, max_length=32)
    security_patch: Optional[str] = Field(default=None, max_length=32)
    secure_lock: bool = False
    device_admin: bool = False
    accessibility_enabled: bool = False
    overlay_enabled: bool = False
    notification_listener: bool = False
    armed: bool = False
    lockdown_active: bool = False
    protection_service_running: bool = False
    sim_state: Optional[str] = Field(default=None, max_length=32)
    battery_percent: Optional[int] = Field(default=None, ge=0, le=100)
    network_type: Optional[str] = Field(default=None, max_length=32)
    location_sharing: bool = False


class GuardLocationPingRequest(BaseModel):
    device_fingerprint: str = Field(min_length=8, max_length=96)
    latitude: float = Field(ge=-90.0, le=90.0)
    longitude: float = Field(ge=-180.0, le=180.0)
    accuracy_meters: Optional[float] = Field(default=None, ge=0.0)
    source: Literal["routine", "emergency", "command", "event"] = "routine"
    captured_at: Optional[datetime] = None


class GuardEventInput(BaseModel):
    client_event_id: str = Field(min_length=4, max_length=64)
    event_type: str = Field(min_length=2, max_length=64)
    severity: Literal["info", "warning", "critical"] = "info"
    source: Optional[str] = Field(default=None, max_length=32)
    note: str = Field(min_length=1, max_length=2000)
    incident_id: Optional[str] = None
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    metadata: dict[str, Any] = Field(default_factory=dict)
    occurred_at: Optional[datetime] = None


class GuardEventBatchRequest(BaseModel):
    device_fingerprint: str = Field(min_length=8, max_length=96)
    events: list[GuardEventInput] = Field(default_factory=list, max_length=100)


class GuardCommandAckRequest(BaseModel):
    device_fingerprint: str = Field(min_length=8, max_length=96)
    status: Literal["acknowledged", "failed", "rejected"] = "acknowledged"
    result: Optional[str] = Field(default=None, max_length=255)
    error: Optional[str] = Field(default=None, max_length=255)


class AdminGuardCommandCreate(BaseModel):
    device_id: str
    command: Literal[
        "request_checkin",
        "request_location_ping",
        "sync_now",
        "engage_lockdown",
        "end_lockdown",
        "stop_siren",
    ] = "request_checkin"
    payload: dict[str, Any] = Field(default_factory=dict)
    reason: str = Field(min_length=3, max_length=500)
    expires_in_minutes: int = Field(default=30, ge=1, le=1440)


class AutopilotSettingsUpdate(BaseModel):
    autonomy: Optional[Literal["observe", "draft"]] = None
    auto_gd_draft: Optional[bool] = None
    auto_checkin: Optional[bool] = None
    auto_emergency_contact: Optional[bool] = None
    notify_admins: Optional[bool] = None
    daily_token_budget: Optional[int] = Field(default=None, ge=1000, le=2_000_000)
    daily_call_budget: Optional[int] = Field(default=None, ge=1, le=1000)
    min_llm_interval_seconds: Optional[int] = Field(default=None, ge=0, le=3600)
    max_actions_per_hour: Optional[int] = Field(default=None, ge=1, le=100)
    device_cooldown_minutes: Optional[int] = Field(default=None, ge=1, le=1440)
    offline_threshold_minutes: Optional[int] = Field(default=None, ge=5, le=1440)
    takeover_cycle_seconds: Optional[int] = Field(default=None, ge=5, le=120)
    provider: Optional[Literal["gemini", "groq"]] = None
    model: Optional[str] = Field(default=None, min_length=3, max_length=80)
    fallback_model: Optional[str] = Field(default=None, min_length=3, max_length=80)


class BlockUserRequest(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class PushTokenRequest(BaseModel):
    device_fingerprint: str = Field(min_length=8, max_length=96)
    fcm_token: str = Field(min_length=20, max_length=512)


class AppNotificationSend(BaseModel):
    target_type: Literal["all", "user", "device"] = "all"
    target_id: Optional[str] = Field(default=None, max_length=96)
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=2000)
    data: dict[str, Any] = Field(default_factory=dict)
    high_priority: bool = True


class AppActivityInput(BaseModel):
    client_event_id: str = Field(min_length=4, max_length=64)
    event_type: str = Field(min_length=2, max_length=48)
    screen: Optional[str] = Field(default=None, max_length=80)
    duration_seconds: Optional[int] = Field(default=None, ge=0, le=86400)
    metadata: dict[str, Any] = Field(default_factory=dict)
    occurred_at: Optional[datetime] = None


class AppActivityBatchRequest(BaseModel):
    device_fingerprint: Optional[str] = Field(default=None, max_length=96)
    events: list[AppActivityInput] = Field(default_factory=list, max_length=100)


class AppReleaseCreate(BaseModel):
    platform: Literal["android"] = "android"
    version_code: int = Field(ge=1)
    version_name: str = Field(min_length=1, max_length=32)
    min_supported_version_code: int = Field(default=1, ge=1)
    apk_url: str = Field(min_length=8, max_length=1024)
    sha256: Optional[str] = Field(default=None, max_length=64)
    size_bytes: Optional[int] = Field(default=None, ge=0)
    release_notes: str = Field(default="", max_length=4000)
    is_active: bool = True


class AppReleaseUpdate(BaseModel):
    version_name: Optional[str] = Field(default=None, min_length=1, max_length=32)
    min_supported_version_code: Optional[int] = Field(default=None, ge=1)
    apk_url: Optional[str] = Field(default=None, min_length=8, max_length=1024)
    sha256: Optional[str] = Field(default=None, max_length=64)
    size_bytes: Optional[int] = Field(default=None, ge=0)
    release_notes: Optional[str] = Field(default=None, max_length=4000)
    is_active: Optional[bool] = None


class AppConfigUpdate(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict)
