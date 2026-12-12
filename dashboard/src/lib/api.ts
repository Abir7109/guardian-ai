const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "/api/backend";

export const TOKEN_STORAGE_KEY = "guardian_admin_token";
export const REFRESH_STORAGE_KEY = "guardian_admin_refresh";

export interface AuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  user_id?: string;
  email?: string;
  full_name?: string;
  role: string;
  preferred_language?: string;
}

let refreshInFlight: Promise<string> | null = null;

async function refreshAccessToken(): Promise<string> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const refreshToken = window.sessionStorage.getItem(REFRESH_STORAGE_KEY);
      if (!refreshToken) {
        throw new Error("Session expired. Please sign in again.");
      }
      const resp = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
        cache: "no-store",
      });
      if (!resp.ok) {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        window.sessionStorage.removeItem(REFRESH_STORAGE_KEY);
        throw new Error("Session expired. Please sign in again.");
      }
      const data = (await resp.json()) as AuthTokenResponse;
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, data.access_token);
      if (data.refresh_token) {
        window.sessionStorage.setItem(REFRESH_STORAGE_KEY, data.refresh_token);
      }
      window.dispatchEvent(
        new CustomEvent<AuthTokenResponse>("guardian:token-refreshed", { detail: data })
      );
      return data.access_token;
    })().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<T> {
  const doFetch = async (authToken?: string) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string> | undefined),
    };
    if (authToken) {
      headers["Authorization"] = `Bearer ${authToken}`;
    }
    return fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      cache: "no-store",
    });
  };

  let resp = await doFetch(token);
  if (resp.status === 401 && token && !path.startsWith("/auth/")) {
    try {
      const refreshed = await refreshAccessToken();
      resp = await doFetch(refreshed);
    } catch {
      // Keep the original 401 response so callers surface a re-login prompt.
    }
  }
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({ detail: resp.statusText }));
    throw new Error(errBody.detail || `Request failed (${resp.status})`);
  }
  return (await resp.json()) as T;
}

export interface DashboardResponse {
  metrics: {
    total_incidents: number;
    active_incidents: number;
    awaiting_review: number;
    closed_incidents: number;
    total_synced_outbox_events: number;
    guard_devices: number;
    guard_devices_online: number;
    guard_lockdowns_active: number;
  };
  status_breakdown: Record<string, number>;
  category_breakdown: Record<string, number>;
  recent_activity: Array<{
    id: string;
    incident_id: string;
    event_type: string;
    note: string;
    actor_role: string;
    timestamp: string;
  }>;
  system_health: {
    database: string;
    ml_models_loaded: boolean;
    ml_model_version: string;
  };
}

export interface AdminIncident {
  id: string;
  user_id: string;
  title: string;
  category: string;
  status: string;
  review_status: string;
  device_brand?: string;
  device_model?: string;
  device_name?: string;
  imei_masked?: string;
  case_file_status?: string;
  has_case_file?: boolean;
  ai_summary?: string;
  missing_fields: string[];
  reviewer_notes?: string;
  occurred_at: string;
  updated_at: string;
}

export interface AdminUser {
  id: string;
  email: string;
  role: "user" | "reviewer" | "admin";
  is_active: boolean;
  full_name: string;
  preferred_language: string;
  created_at: string;
  blocked_at?: string | null;
  blocked_reason?: string | null;
}

export interface AppRelease {
  id: string;
  platform: string;
  version_code: number;
  version_name: string;
  min_supported_version_code: number;
  apk_url: string;
  sha256?: string | null;
  size_bytes?: number | null;
  release_notes: string;
  is_active: boolean;
  published_at?: string | null;
  created_at?: string | null;
}

export interface AppConfigValues {
  admin_messages_enabled: boolean;
  photo_capture_default: boolean;
  command_poll_minutes: number;
  maintenance_banner: string;
  force_update_message: string;
}

export interface AdminNotificationRow {
  id: string;
  user_id: string;
  user_email?: string | null;
  target_device_id?: string | null;
  title: string;
  body: string;
  is_read: boolean;
  sent_at?: string | null;
  created_at?: string | null;
}

export interface NotificationSendResult {
  notification_ids: string[];
  recipients: number;
  push: {
    sent: number;
    failed: number;
    skipped: number;
    invalid_tokens: number;
  };
  push_enabled: boolean;
  fcm_configured: boolean;
}

export interface UsageOverview {
  window_days: number;
  generated_at: string;
  sessions: number;
  avg_session_seconds: number;
  active_users: number;
  total_users: number;
  blocked_users: number;
  new_users: number;
  device_total: number;
  device_online: number;
  push_ready_devices: number;
  daily: Array<{ date: string; active_users: number; sessions: number }>;
  top_screens: Array<{ screen: string; count: number }>;
  top_features: Array<{ feature: string; count: number }>;
  versions: Array<{ app_version: string; devices: number }>;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  publisher: string;
  source_url: string;
  last_verified: string;
  language: string;
  jurisdiction: string;
  trust_level: string;
  is_active: boolean;
}

export interface AIMonitoring {
  llm_config: {
    primary_provider: string;
    fallback_provider: string;
    groq_model: string;
    gemini_model: string;
    groq_configured: boolean;
    gemini_configured: boolean;
  };
  ai_stats: {
    total_requests: number;
    fallback_requests: number;
    avg_latency_ms: number;
    total_tokens: number;
  };
  ml_stats: {
    models_loaded: boolean;
    model_version: string;
    best_activity_classifier: string;
    best_anomaly_detector: string;
    total_inferences: number;
  };
  feature_breakdown?: Record<string, number>;
  provider_breakdown?: Record<string, number>;
  recent_interactions?: AIInteraction[];
}

export interface AIInteraction {
  id: string;
  feature: string;
  provider: string;
  model_name: string;
  used_fallback: boolean;
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  status: string;
  created_at: string;
}

export interface AIBriefing {
  briefing: string;
  provider_used: string;
  model_used: string;
  used_fallback: boolean;
  generated_at: string;
  stats: {
    total_incidents: number;
    active_incidents: number;
    awaiting_review: number;
    online_devices: number;
    total_devices: number;
    lockdowns: number;
    critical_events_24h: number;
    top_category: string;
    ai_requests: number;
    ai_fallbacks: number;
  };
}

export interface AICitation {
  doc_id: string;
  title: string;
  publisher: string;
  source_url: string;
  last_verified: string;
  score: number;
  excerpt: string;
}

export interface AIChatResponse {
  answer: string;
  language: string;
  provider_used: string;
  model_used: string;
  used_fallback: boolean;
  grounded: boolean;
  citations: AICitation[];
  uncertainty_notice?: string;
}

export interface VerifiedClaim {
  claim: string;
  entities: string[];
}

export interface UnsupportedClaim {
  claim: string;
  entities: string[];
  reason: string;
}

export interface ClaimVerificationResponse {
  verified_claims: VerifiedClaim[];
  unsupported_claims: UnsupportedClaim[];
  citations_used: AICitation[];
  coverage: number;
  checked_entities: number;
  disclaimer: string;
}

export async function verifyClaims(
  text: string,
  token: string
): Promise<ClaimVerificationResponse> {
  return apiFetch<ClaimVerificationResponse>(
    "/ai/verify-claims",
    {
      method: "POST",
      body: JSON.stringify({ text }),
    },
    token
  );
}

export interface AIAssessment {
  assessment_type: string;
  gd_readiness_score: number;
  observed_signals: string[];
  missing_information: string[];
  rule_trace: Array<{ rule: string; passed: boolean; weight: number }>;
  recommended_next_action: string;
  uncertainty_notice: string;
}

export interface AdminGuardDevice {
  id: string;
  user_id: string;
  user_email?: string;
  user_name?: string;
  device_fingerprint: string;
  label: string;
  manufacturer?: string;
  brand?: string;
  model?: string;
  android_version?: string;
  app_version?: string;
  security_patch?: string;
  secure_lock: boolean;
  device_admin: boolean;
  accessibility_enabled: boolean;
  overlay_enabled: boolean;
  notification_listener: boolean;
  armed: boolean;
  lockdown_active: boolean;
  protection_service_running: boolean;
  sim_state?: string;
  battery_percent?: number;
  network_type?: string;
  pending_commands: number;
  online: boolean;
  seconds_since_seen?: number;
  last_seen_at?: string;
  last_heartbeat_at?: string;
  last_latitude?: number;
  last_longitude?: number;
  last_location_accuracy?: number;
  last_location_at?: string;
  last_location_source?: string;
  location_sharing: boolean;
  location_age_seconds?: number;
  emergency_contact?: EmergencyContactSummary | null;
  push_ready?: boolean;
  fcm_token_updated_at?: string | null;
}

export interface LiveMapDevice {
  id: string;
  user_id: string;
  user_email?: string;
  user_name?: string;
  label: string;
  brand?: string;
  model?: string;
  online: boolean;
  armed: boolean;
  lockdown_active: boolean;
  battery_percent?: number;
  network_type?: string;
  sim_state?: string;
  location_sharing: boolean;
  latitude?: number;
  longitude?: number;
  accuracy_meters?: number;
  location_source?: string;
  last_location_at?: string;
  location_age_seconds?: number;
  last_seen_at?: string;
  seconds_since_seen?: number;
}

export interface EmergencyContactAlert {
  id: string;
  incident_id: string;
  contact_id: string;
  status: string;
  provider: string;
  to_masked?: string | null;
  voice_call_sid?: string | null;
  sms_message_sid?: string | null;
  link_expires_at?: string | null;
  download_count: number;
  last_downloaded_at?: string | null;
  error_code?: string | null;
  error_detail?: string | null;
  triggered_by_role: string;
  created_at: string;
  updated_at: string;
}

export interface EmergencyContactSummary {
  id: string;
  name: string;
  relationship_label: string;
  phone_masked: string;
  preferred_language: "en" | "bn";
  emergency_consent: boolean;
  is_primary_emergency: boolean;
  alert?: EmergencyContactAlert | null;
}

export interface EmergencyContactCallIntentResponse {
  contact_id: string;
  incident_id?: string | null;
  device_id?: string | null;
  name: string;
  phone_e164: string;
  preferred_language: "en" | "bn";
  alert_status?: string | null;
  audit_recorded: boolean;
}

export interface EmergencyContactProviderStatus {
  provider: string;
  configured: boolean;
  live: boolean;
  detail: string;
  account_configured?: boolean;
  voice_sender_configured?: boolean;
  sms_sender_configured?: boolean;
}

export interface LiveMapEmergency {
  incident_id: string;
  device_id: string;
  device_label?: string;
  title: string;
  category: string;
  status: string;
  severity: string;
  source?: string;
  note: string;
  latitude?: number;
  longitude?: number;
  occurred_at: string;
  case_file_status: string;
  emergency_contact?: EmergencyContactSummary | null;
}

export interface LiveMapResponse {
  generated_at: string;
  devices: LiveMapDevice[];
  emergencies: LiveMapEmergency[];
}

export interface EmergencyBriefFreshness {
  events_age_seconds?: number;
  device_seen_age_seconds?: number;
  location_age_seconds?: number;
  case_file_age_seconds?: number;
}

export interface EmergencyBriefAction {
  key: string;
  title: string;
  detail: string;
  priority: "critical" | "high" | "medium";
  timeframe: string;
  requires_confirmation: boolean;
}

export interface EmergencyBriefEvidence {
  label: string;
  value: string;
}

export interface EmergencyBriefResponse {
  incident_id?: string | null;
  device_id?: string | null;
  device_label?: string | null;
  severity: "low" | "medium" | "high" | "critical";
  confidence: "low" | "medium" | "high";
  summary: string;
  bullets: string[];
  missing_information: string[];
  recommended_actions: EmergencyBriefAction[];
  evidence: EmergencyBriefEvidence[];
  data_freshness: EmergencyBriefFreshness;
  sources: AICitation[];
  grounded: boolean;
  used_fallback: boolean;
  summary_cached: boolean;
  provider_used: string;
  model_used: string;
  generated_at: string;
  disclaimer: string;
  emergency_contact?: EmergencyContactSummary | null;
}

export interface CaseFileListItem {
  id: string;
  incident_id: string;
  incident_title: string;
  category: string;
  incident_status: string;
  review_status: string;
  device_name?: string;
  imei_masked?: string;
  version: number;
  source: string;
  case_file_status: string;
  is_official_gd: boolean;
  draft_preview: string;
  missing_information: string[];
  owner_email?: string;
  owner_name?: string;
  created_at: string;
}

export interface CaseFileTimelineEntry {
  event_type: string;
  note: string;
  actor_role: string;
  timestamp: string;
}

export interface CaseFileDetail {
  incident_id: string;
  title: string;
  category: string;
  status: string;
  review_status: string;
  case_file_status: string;
  device_name?: string;
  imei_masked?: string;
  is_official_gd: boolean;
  disclaimer: string;
  structured_payload: Record<string, unknown>;
  draft_text?: string;
  draft_source?: string;
  draft_version?: number;
  draft_created_at?: string;
  coordinates?: {
    latitude: number;
    longitude: number;
    accuracy_meters?: number;
    captured_at: string;
    consent_granted: boolean;
  };
  timeline: CaseFileTimelineEntry[];
  missing_information: string[];
  owner: {
    user_id: string;
    email?: string;
    name?: string;
  };
}

export interface IncidentAgentTimelineItem {
  timestamp: string;
  event_type: string;
  note: string;
  actor_role: string;
}

export interface IncidentAgentReadiness {
  score: number;
  level: "low" | "medium" | "high";
  observed: string[];
  missing: string[];
  rule_trace: Array<{ rule: string; passed: boolean; weight: number }>;
}

export interface IncidentAgentAction {
  key: string;
  title: string;
  detail: string;
  priority: "critical" | "high" | "medium";
  timeframe: string;
  completed: boolean;
  requires_confirmation: boolean;
}

export interface IncidentAgentGuardContext {
  device_id: string;
  label: string;
  armed: boolean;
  lockdown_active: boolean;
  sim_state?: string;
  battery_percent?: number;
  network_type?: string;
  last_seen_at?: string;
  location_sharing: boolean;
  location_age_seconds?: number;
  latest_events: Array<{
    event_type: string;
    severity: string;
    note: string;
    source?: string;
    occurred_at?: string;
  }>;
}

export interface IncidentAgentToolTrace {
  tool: string;
  status: string;
  detail?: string;
}

export interface IncidentAgentResponse {
  incident_id: string;
  language: string;
  summary: string;
  timeline: IncidentAgentTimelineItem[];
  readiness: IncidentAgentReadiness;
  missing_info: string[];
  next_actions: IncidentAgentAction[];
  draft: string;
  citations: AICitation[];
  tool_trace: IncidentAgentToolTrace[];
  confidence: "low" | "medium" | "high";
  requires_confirmation: boolean;
  grounded: boolean;
  used_fallback: boolean;
  provider_used: string;
  model_used: string;
  guard_context?: IncidentAgentGuardContext;
  disclaimer: string;
  generated_at: string;
}

export interface GuardCommand {
  id: string;
  device_id: string;
  command: string;
  status: string;
  reason?: string;
  payload: Record<string, unknown>;
  requested_by_user_id?: string;
  result?: Record<string, unknown>;
  last_error?: string;
  requested_at: string;
  delivered_at?: string;
  acknowledged_at?: string;
  expires_at?: string;
}

export interface GuardCommandCreateResponse {
  id: string;
  status: string;
  command: string;
  reason: string;
  expires_at?: string;
  note: string;
}

export interface AdminGuardEvent {
  id: string;
  device_id: string;
  incident_id?: string;
  event_type: string;
  severity: "info" | "warning" | "critical";
  source?: string;
  note: string;
  latitude?: number;
  longitude?: number;
  metadata: Record<string, unknown>;
  occurred_at: string;
}

export interface AuditLogEntry {
  id: string;
  actor_user_id?: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id?: string;
  details: Record<string, unknown>;
  created_at: string;
}

export type DeviceLogLevel = "debug" | "info" | "warn" | "error";

export interface DeviceLogEntry {
  id: string;
  device_id: string;
  device_label?: string | null;
  tester_name?: string | null;
  session_id?: string | null;
  app_version?: string | null;
  android_version?: string | null;
  level: DeviceLogLevel;
  tag: string;
  message: string;
  metadata: Record<string, unknown>;
  occurred_at: string;
  received_at: string;
}

export interface DeviceLogTailResponse {
  logs: DeviceLogEntry[];
  server_time: string;
}

export interface AutopilotConfig {
  enabled: boolean;
  autonomy: "observe" | "draft";
  auto_gd_draft: boolean;
  auto_checkin: boolean;
  auto_emergency_contact: boolean;
  notify_admins: boolean;
  auto_location_ping: boolean;
  allow_paid_fallback: boolean;
  daily_token_budget: number;
  daily_call_budget: number;
  min_llm_interval_seconds: number;
  max_actions_per_hour: number;
  device_cooldown_minutes: number;
  offline_threshold_minutes: number;
  takeover_cycle_seconds: number;
  provider: "gemini" | "groq";
  model: string;
  fallback_model: string;
  last_engaged_at?: string | null;
  last_disengaged_at?: string | null;
  last_tick_at?: string | null;
  updated_at?: string | null;
}

export interface AutopilotActivity {
  id: string;
  kind: string;
  title: string;
  detail: string;
  status: "info" | "success" | "warning" | "error";
  incident_id?: string | null;
  device_id?: string | null;
  tokens_used: number;
  created_at: string;
}

export interface AutopilotUsage {
  calls_today: number;
  tokens_today: number;
  calls_cap: number;
  tokens_cap: number;
  actions_last_hour: number;
  actions_cap: number;
  provider: string;
  provider_calls_today: number;
  provider_tokens_today: number;
  free_requests_per_day?: number | null;
  free_tokens_per_day?: number | null;
  free_requests_per_minute?: number | null;
  budget_block_reason?: string | null;
}

export interface AutopilotStatus {
  config: AutopilotConfig;
  armed: boolean;
  engaged_at?: string | null;
  last_disengaged_at?: string | null;
  last_tick_at?: string | null;
  elapsed_seconds: number;
  usage: AutopilotUsage;
  counts_since_engage: Record<string, number>;
  activity: AutopilotActivity[];
  emergency_contact_provider?: EmergencyContactProviderStatus;
}

export interface AutopilotSettingsPayload {
  autonomy?: "observe" | "draft";
  auto_gd_draft?: boolean;
  auto_checkin?: boolean;
  auto_emergency_contact?: boolean;
  notify_admins?: boolean;
  daily_token_budget?: number;
  daily_call_budget?: number;
  min_llm_interval_seconds?: number;
  max_actions_per_hour?: number;
  device_cooldown_minutes?: number;
  offline_threshold_minutes?: number;
  takeover_cycle_seconds?: number;
  provider?: "gemini" | "groq";
  model?: string;
  fallback_model?: string;
}
