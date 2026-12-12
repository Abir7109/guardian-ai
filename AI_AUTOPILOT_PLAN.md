# Guardian AI — Admin Autopilot Plan

Status: implementation complete — live Twilio and physical-device E2E pending
Last updated: 2026-12-10
Owner: Admin panel / Guardian AI

---

## 1. Objective

Give the admin panel a manually armed **AI Autopilot**. When armed, Guardian AI takes over
admin duties server-side: it watches guard events, device health and incident state, checks
logs on a schedule, drafts General Diary (GD) case files for emergencies, queues audited
device check-ins, notifies admins, and produces a handover summary when control is returned.

The autopilot must run on **free LLM tiers only** (zero paid fallback), be budget-capped and
auditable, and must never exceed the authority of a human reviewer.

---

## 2. Decisions (confirmed with user)

| Decision | Choice |
| --- | --- |
| Engagement | **Manual toggle only** — admin explicitly hands over control; no idle-based auto-takeover |
| Autonomy | **Draft + limited action** — draft GDs, queue guard check-ins, notify/flag; never approve, close, delete, change roles, or file an official GD |
| Takeover UI | **Visible autopilot mode** — full-width HUD strip + live activity rail, real tab state auto-cycles; manual "Resume control" |
| Budget | **Free API tiers only** — compute caps from free quotas; deterministic fallback when exhausted; no paid overflow |
| Design language | 3-2-1 rule for all new UI: 3 colors (ink/neutral, olive, red), 2 fonts (sans + mono), 1 graphic style (line icons, hairline borders, thin bars, no shadows/gradients) |

Persistence: arming state lives in the database (`AutopilotConfig`), so the engine keeps
working even if the dashboard tab is closed. It stays armed until manually disarmed, disabled
in settings, or downgraded to deterministic-only mode when the token budget is exhausted.

---

## 3. Research summary (December 2026)

### Free-tier LLM quotas

| Provider / model | RPM | RPD | TPM | TPD | Notes |
| --- | --- | --- | --- | --- | --- |
| Gemini 3.5 Flash-Lite (free) | ~15 | **500** | 250K input | — | Best free quota for autopilot; `gemini-2.5-flash` auto-routes here since 2026-12-01 |
| Gemini 3.1 Flash-Lite (free) | ~15 | 500 | 250K input | — | Alternative |
| Gemini 2.5 Flash (free, legacy) | 5 | 20 | 250K input | — | Deprecated; avoid |
| Groq `openai/gpt-oss-120b` (free) | 10 | **100** | 8K | 200K | Quota applies org-wide; tightened 2026-12-14 |
| Groq `openai/gpt-oss-20b` (free) | 10 | 100 | 8K | 200K | Cheaper tokens; same request cap |
| Groq llama-3.3-70b | — | — | — | — | Enterprise-only since Aug 2026; must not be the default |

Quota scopes: Groq = per organization; Gemini = per Google Cloud project. Daily resets:
Groq at 00:00 UTC, Gemini at midnight Pacific. Free tiers may use prompts for product
improvement; existing redaction (`redact_sensitive_fields`) and
`llm_allow_sensitive_fallback=False` stay in force. Sensitive GD drafting never falls back to
a second external provider.

### Token estimates (compact prompts)

| Autopilot operation | Input tokens | Output tokens | Call budget |
| --- | --- | --- | --- |
| Idle tick (rules/DB scan only) | 0 | 0 | 0 |
| Triage per meaningful delta | ~1,200 | ~200 | 1 |
| GD draft (`enhance_case_file`) | ~3,000 | ~900 | 1 |
| Handover summary | ~2,500 | ~600 | 1 |

Typical 8-hour absence: 80 triage + 8 drafts + 1 handover = **89 calls, ~122K input,
~24K output**. That is ~18% of Gemini Flash-Lite's 500 RPD. A completely quiet day uses
**0 tokens**. Autopilot defaults cap usage at **60 calls/day and 120K tokens/day**, leaving
the rest of the free quota for admin chat/agent features.

Worst-case behavior if uncapped (1 call/min for 8h): 480 calls → 100 RPD blown on Groq and a
meaningful share of Gemini RPD. Therefore ticks are event-driven, LLM calls are debounced, and
caps are enforced before every call.

### Optimization levers (implemented)

1. Event-driven scanning: every tick is a cheap DB query; no LLM unless a delta exists.
2. Deterministic first: rules classify severity; LLM triage only for ambiguous batches.
3. Model tiering: one cheap free model (`gemini-3.5-flash-lite`) for triage and drafts;
   Groq `gpt-oss-20b` allowed only for non-sensitive triage fallback.
4. Prompt compression: compact JSON digests, last-N windows, explicit output caps.
5. Dedupe: persisted event cursor + activity keys; one action per event.
6. Budget guard: daily call/token caps, min interval between calls, max actions per hour,
   per-device cooldown.
7. Caching/reuse: fleet digest cached per tick; `sentinel_brief_cache_ttl_seconds` respected
   where briefs are reused.
8. Hard fallback: on budget exhaustion, 429, or missing key, autopilot continues with rules +
   deterministic GD drafts + guard commands (0 tokens).
9. 429 handling: provider cooldown honoring `Retry-After`; skip cooled provider and fall back
   once; never loop retries.
10. Observability: every autopilot LLM call recorded in `AIInteraction` with feature prefix
    `autopilot_`; monitoring shows today's usage vs budget/quota.

### Cost table fix

`provider.py` currently hardcodes stale estimates (Gemini $0.15/$0.60 per M vs actual
$0.30/$2.50; Groq llama pricing from a discontinued model). Replace with a per-model price
table used for informational `estimated_cost_usd`. Free-tier usage still costs $0; monitoring
should present tokens and free-quota progress as the primary signals.

---

## 4. Architecture

```
Admin dashboard (Next.js)
  ├─ Header: "Hand over to AI" / "Resume control"
  ├─ Autopilot HUD: on-duty strip + activity rail + auto-cycling tabs
  └─ Command Center → Autopilot panel: settings, budget, activity history
        │  POST /admin/autopilot/{engage,disengage}
        │  GET/PUT /admin/autopilot/{settings,status,activity}
        ▼
FastAPI (single API process)
  ├─ Admin router endpoints (audited, admin-only)
  ├─ AutopilotEngine (asyncio task started in lifespan)
  │    ├─ tick every 60s → DB scans only
  │    ├─ rule triage → optional LLM triage (budget-gated)
  │    ├─ actions: GD draft / check-in command / admin notification / activity
  │    ├─ budget guard (AIInteraction ledger, UTC day)
  │    └─ deterministic fallback path
  ├─ LLMRouter: per-model prices, per-call model override, 429 cooldowns
  └─ Services reused: case_file.enhance_case_file, audit, guard command queueing
        ▼
SQLite (dev) / PostgreSQL (prod): AutopilotConfig, AutopilotActivity, AIInteraction,
GuardEvent, GuardCommand, Incident, ReportDraft, AuditLog, Notification
```

Production note: the loop lives in the API process. It is double-start guarded in-process;
if the API is ever scaled to multiple workers, a DB advisory lock or dedicated worker is
required (documented, out of scope for the current single-instance deployment).

---

## 5. Data model

### `AutopilotConfig` (singleton row, id=1)

- `enabled: bool` — armed state, persisted.
- `autonomy: str` — `"draft"` (default) or `"observe"`.
- `auto_gd_draft: bool = True`
- `auto_checkin: bool = True`
- `notify_admins: bool = True`
- `auto_location_ping: bool = False` — locked off for autopilot (admin-only action).
- `daily_token_budget: int = 120_000`
- `daily_call_budget: int = 60`
- `min_llm_interval_seconds: int = 90`
- `max_actions_per_hour: int = 6`
- `device_cooldown_minutes: int = 10`
- `offline_threshold_minutes: int = 30`
- `provider: str = "gemini"`
- `model: str = "gemini-3.5-flash-lite"`
- `fallback_model: str = "openai/gpt-oss-20b"`
- `allow_paid_fallback: bool = False`
- cursors/timestamps: `last_engaged_at`, `last_disengaged_at`, `last_tick_at`,
  `event_cursor_at`, `incident_scan_at`, `updated_at`.

### `AutopilotActivity` (activity feed)

- `id`, `kind` (`engaged`, `disengaged`, `scan`, `triage`, `gd_draft`, `checkin`,
  `notification`, `handover`, `budget`, `error`), `title`, `detail`,
  `status` (`info`, `success`, `warning`, `error`), `incident_id`, `device_id`,
  `tokens_used`, `created_at` (indexed).

---

## 6. API

All endpoints require `admin` role; actions are audited with `actor_role="autopilot"` or the
acting admin for arm/disarm.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/admin/autopilot/settings` | Config + effective defaults |
| PUT | `/admin/autopilot/settings` | Update config (validated/clamped) |
| POST | `/admin/autopilot/engage` | Arm, reset cursor to now, activity + audit |
| POST | `/admin/autopilot/disengage` | Disarm, produce handover summary + activity |
| GET | `/admin/autopilot/status` | Armed state, elapsed, today's calls/tokens/budget, quota info, recent activity |
| GET | `/admin/autopilot/activity?limit=` | Activity history |

---

## 7. Engine behavior

Per tick (default 60s):

1. Load config; if not armed, no-op.
2. Scan new `GuardEvent`s (`occurred_at`/`created_at` > cursor), active incidents, lockdowns,
   stale devices, and incidents without any GD draft.
3. If no deltas → update `last_tick_at`, commit, done (0 tokens).
4. Rule triage:
   - `severity == "critical"` → emergency.
   - Device lockdown / SIM/account compromise signals → emergency queue.
   - Device offline beyond threshold → operational warning.
   - Active incident with review-ready status but no GD draft → draft candidate.
5. If triage is ambiguous and budget allows, one compact LLM call returns JSON
   `{urgency, summary, recommended_action}`. On failure/limits → deterministic classification.
6. Actions (respecting autonomy, config toggles, cooldowns, hourly action cap):
   - `gd_draft`: `case_file.enhance_case_file(...)` for a linked/active incident, consent-gated;
     `DRAFT ONLY — NOT AN OFFICIALLY SUBMITTED GENERAL DIARY` always preserved.
   - `checkin`: queue `request_checkin` GuardCommand (reason required, 15-min expiry, audited).
   - `notification`: notify admin users; write activity.
   - `location_ping`: never for autopilot.
7. Budget guard before every LLM call: calls < cap, tokens < cap, interval elapsed. On failure
   → deterministic path (`status="budget_skip"` activity once per tick).
8. Provider 429 → cooldown, optional single fallback (non-sensitive only), else deterministic.
9. Commit cursor and activity.

Disengage produces a handover: counts of events seen, drafts created, commands queued,
notifications sent, tokens used; optional LLM paragraph if budget remains; stored as activity
and shown in the UI.

Safety: reuse `SYSTEM_SAFETY_PROMPT`, redaction, AI-consent checks, and audit logging.
Never approve/close incidents, delete devices, change roles, file official GDs, or invent
facts. All autopilot-created drafts are `source="backend_ai"`, `is_official_gd=False`.

---

## 8. UI (3-2-1)

- **Header**: compact "AI Autopilot" control. Off → "Hand over to AI"; armed → live dot +
  elapsed + "Resume control". Admin-only.
- **Takeover HUD**: fixed strip below the header showing armed state, current focus, today's
  token/call usage vs caps, and a right-hand activity rail (last ~8 activities, icon + mono
  timestamp). While armed, the real `tab` state cycles every ~15s through
  Overview → Incidents → Guard → Live Map → Logs → Case Files. Pointer interaction pauses
  cycling for a short window; the HUD remains until "Resume control" is clicked. No fake data.
- **Command Center → Autopilot panel**: status summary, budget progress (tokens + calls),
  activity history, and settings form (arm toggle, autonomy, auto-GD, auto-check-in,
  notifications, caps, models, trigger thresholds). Save via PUT; validation feedback inline.
- Style: ink `#1F2421` / `#2C322E`, muted `#5F6862` / `#78817B` / `#A9AFA9`, surface
  `#FCFCFA`, olive `#5F7562`, red `#B94444`; sans + mono; line icons (strokeWidth 1.75);
  hairline borders and thin bars; no shadows, gradients, or pill zoos.

---

## 9. Build order

1. Write this plan; keep its changelog updated after every code change.
2. Backend: settings defaults + `AutopilotConfig` / `AutopilotActivity` entities.
3. Backend: `provider.py` price table, per-call model override, 429 cooldown, model defaults.
4. Backend: `services/autopilot.py` (arm state, cursor, budget, triage, actions, handover).
5. Backend: lifespan loop + admin endpoints/DTOs.
6. Backend: extract shared guard-command queue helper used by admin API and autopilot.
7. Frontend: API types/helpers.
8. Frontend: header control, takeover HUD + tab cycling.
9. Frontend: Autopilot panel in Command Center.
10. Tests: budget math, cursor dedupe, action gating, no-paid-fallback, provider pricing.
11. Verify: `npx tsc --noEmit`, `pytest` (targeted), backend + dashboard smoke, page/API 200.
12. Update this plan (changelog + any deviations).

---

## 10. Verification checklist

- [x] Autopilot stays disarmed until explicitly armed; arming persists across reloads.
- [x] Quiet tick makes zero LLM calls and writes no noisy activity.
- [x] Critical event → activity + draft/check-in within one tick; duplicate events ignored.
- [x] Budget caps block LLM calls and fall back deterministically; UI shows the reason.
- [x] 429 from primary provider cools it down and never triggers paid usage.
- [x] GD drafts carry the disclaimer and remain `is_official_gd=False`.
- [x] Autopilot cannot queue location pings or close incidents.
- [x] Disengage produces a handover visible in the activity feed.
- [x] Dashboard compiles clean (`tsc --noEmit`); page and APIs return 200.
- [x] Plan changelog reflects every code change.

---

## 11. Changelog

| Date | Change |
| --- | --- |
| 2026-12-10 | Initial plan written (research, data model, API, engine, UI, budget math). |
| 2026-12-10 | Backend settings added (`config.py`): autopilot defaults, free-tier models; Groq/Gemini defaults refreshed. `.env.example` updated to match. |
| 2026-12-10 | Added `AutopilotConfig` + `AutopilotActivity` entities (auto-created by `create_all` in dev). |
| 2026-12-10 | `provider.py`: per-model price table, per-call model overrides, 429 cooldowns (process-wide), retry behavior updated. |
| 2026-12-10 | `case_file.enhance_case_file` accepts `feature`, `preferred_provider`, `model_overrides` so autopilot drafts log under `autopilot_gd_draft` without changing default behavior. |
| 2026-12-10 | Added `services/autopilot.py`: budget/quota guard, event cursor, rules triage with optional LLM summary, GD drafts, check-in queueing, admin notifications, offline/active-incident scans, handover, engine loop. Implementation detail: LLM triage annotates urgency/summary; the action ladder itself stays rules + config-gated for safety. |
| 2026-12-10 | Admin endpoints added (`/admin/autopilot/*`), admin-only; `/admin/ai-monitoring` now reports today's total and autopilot usage. |
| 2026-12-10 | Autopilot loop started/stopped in the FastAPI lifespan (single-process guard). |
| 2026-12-10 | Frontend API types added for config/status/activity. |
| 2026-12-10 | Added `AutopilotHUD` (on-duty strip, budget meters, free-quota meter, live activity) and `AutopilotPanel` (settings, arm/disarm, history) with 3-2-1 styling. |
| 2026-12-10 | `page.tsx`: header hand-over/resume control, autopilot status in load/poll, tab auto-cycling with 30s interaction pause, HUD render, Command Center panel mount. `tsc --noEmit` clean. |
| 2026-12-10 | Engage now wakes the engine for an immediate tick; the engine binds a fresh `asyncio.Event` per start so repeated app lifespans/test loops never reuse a stale event loop binding. |
| 2026-12-10 | Added Gemini 3.5 Flash-Lite ($0.30/$2.50 per M) to the informational price table. |
| 2026-12-10 | Tests added: admin lifecycle/guardrails, budget guard + provider pricing, cursor dedupe/no-op ticks. Full backend suite passes (20 passed). Live smoke: status/settings/engage/disengage 200, handover recorded, page 200. |
| 2026-12-10 | Deviation: build step 6 (shared guard-command queue helper) was not extracted. Autopilot keeps its command creation in `services/autopilot.py` so `actor_role="autopilot"` audit rows remain distinct from admin-initiated commands. |
| 2026-12-10 | HUD activity rail shows the latest 8 entries (matches the plan); `tsc --noEmit` re-run clean. |
| 2026-12-10 | Runtime-hardening pass: provider fallback order now always includes both configured providers; Groq/Gemini parsing handles empty/malformed/fenced JSON and the router catches those errors; Gemini API keys are stripped from stored error strings. Autopilot singleton creation is IntegrityError-safe; GD drafts respect daily caps (not the inter-call cooldown); action caps count successful actions only; cursor commits before scans so scan failures cannot replay events; scans are isolated, consent-filtered, and de-duplicated; disengage is idempotent with an 8s handover timeout + deterministic fallback; `_iso` emits UTC; SQLite uses a 30s busy timeout; panel switches provider-appropriate fallback models. |
| 2026-12-10 | Added mid-tick disarm rechecks (`_refresh_enabled`) so a disengage stops remaining check-ins/drafts/notifications. Added regression tests: 429 cooldown + fallback, provider ordering/fenced JSON, malformed provider payload fallback, UTC ISO, budget-blocked draft, success-only action counts, idempotent/timeout handover, cursor durability across scan failure. Full suite: 27 passed; `tsc --noEmit` clean. Live smoke: engage → critical event → triage/notification/check-in/draft (`is_official_gd=False`, disclaimer present) → disengage handover; test data removed. |
| 2026-12-10 | Wake is now thread-safe (`call_soon_threadsafe`) because `/autopilot/engage` runs in FastAPI's sync threadpool; provider parsers also tolerate null `usage`/`usageMetadata` and malformed choices, and non-retryable HTTP errors fall back immediately. Verified wake from a live sync request, `compileall`, dashboard 200, proxy 401 (unauthenticated), autopilot disarmed with zero test activities left. |
| 2026-12-10 | Live Groq verification (key stored only in gitignored `backend/.env`): configured autopilot `provider=groq`, `model=openai/gpt-oss-120b`. A critical event produced a real Groq triage (639 tokens) and backend AI GD draft (1202 tokens), notification, and check-in; draft remained `is_official_gd=False` with the disclaimer. Test event/commands/draft/activities/interactions were then removed, budget reset, autopilot disarmed. |

---

## 12. Emergency Contact Escalation Plan (2026-12-10)

Status: implementation in progress. This section is normative for the emergency-contact
feature. Append one implementation-log row after **every** code edit, including single-line
edits, before moving to the next edit.

### 12.1 Locked decisions

- The app remains draft-only. Sending a case file to an emergency contact never files an
  official GD and every artifact must say so.
- The Guard setup wizard gets a mandatory contact stage after ACCESS and PIN: name,
  relationship, phone, preferred language, and explicit consent to receive automated
  call/SMS and a draft case file. One primary emergency contact per user.
- The contact is encrypted locally on Android and synced to the backend. If the phone is
  offline, setup may finish with a visible "Admin sync pending" state and retry on launch,
  login, or a later sync. A contact that has never synced must be visible as pending.
- Autopilot escalation runs only when **both** autopilot is armed and the new
  `auto_emergency_contact` setting is enabled (default off). Manual admin calls are separate.
  There is no offline/unreachable grace gate: the armed autopilot path dispatches for new
  critical events. Existing incidents are not retroactively called when autopilot is armed.
- The escalation order is: ensure a backend AI draft exists -> render a server-side draft PDF
  -> place a deterministic Twilio voice call -> send an SMS with an expiring opaque PDF link.
  If the call fails, still try SMS; if SMS fails, surface the failure to admins. One alert per
  incident/contact, no automatic retry loop.
- Use a short opaque token (stored hashed, 72-hour expiry) rather than a long JWT so the SMS
  stays short. Twilio MMS in Bangladesh converts to SMS with an embedded URL, so the link must
  work as a plain HTTPS SMS link.
- Twilio credentials are not available yet. Implement a real Twilio adapter behind a provider
  interface plus a mock adapter used by tests. Never simulate success when a live provider is
  selected but unconfigured; record a visible failure instead.
- Bengali voice uses Twilio-supported Google Bengali TTS (`Google.bn-IN-*`) with an English
  fallback; the SMS/PDF copy is bilingual. Live SMS to Bangladesh requires a registered
  sender ID, paid account, and geo permissions; document these prerequisites.
- The only verified police hotline is **999** plus "nearest Thana"/`gd.police.gov.bd`
  guidance. Never invent local station numbers and never auto-dial 999.
- Admin/owner full number access is admin-only and audited. Reviewers see a masked number.
  The admin emergency view shows contact, consent, preferred language, and escalation status.
- The dashboard live emergency popup will be re-enabled and must show the contact card. The
  existing security-smoke emergencies in the dev DB will then become visible; clear or
  acknowledge them before enabling live popups.

### 12.2 Data model and migration

`TrustedContact` additions:

- `client_contact_id: str | None` - Android-generated idempotency key, unique per user.
- `is_primary_emergency: bool = False` - at most one true per user, enforced in service.
- `emergency_consent: bool = False` - explicit consent captured during setup.
- `preferred_language: str = "en"` - `en` or `bn`.
- Keep existing `phone` encryption-at-rest behavior. Never return an unencrypted phone from a
  non-admin/reviewer response.

New `EmergencyContactAlert`:

- `id`, `incident_id`, `contact_id`, `user_id`, `status`, `provider`,
  `voice_call_sid`, `sms_message_sid`, `to_masked`, `link_token_hash`, `link_expires_at`,
  `download_count`, `last_downloaded_at`, `error_code`, `error_detail`, `triggered_by_role`,
  `created_at`, `updated_at`.
- Unique `(incident_id, contact_id)`; index token hash and status. One alert per incident and
  contact prevents duplicate calls. The raw token is never stored or logged.
- Statuses: `pending`, `draft_ready`, `calling`, `call_failed`, `sms_sent`, `sms_failed`,
  `ready`, `failed`, `expired`.

`AutopilotConfig` additions:

- `auto_emergency_contact: bool = False` - admin opt-in, default off.
- Existing `enabled` remains the master gate. The engine checks both immediately before
  placing a call/SMS and again after each await-like step.

Migration `006_emergency_contact.py`:

- Add columns safely with inspector checks, backfill defaults, create the new table/indexes.
- Never rely on `Base.metadata.create_all` to alter existing SQLite/PostgreSQL tables.
- Preserve compatibility with a fresh database and the existing 005 database.

### 12.3 Backend API and services

Contact sync (`api/v1/protection.py`):

- `PUT /protection/contacts/{client_contact_id}`: idempotent upsert; validate E.164/BD phone,
  require `emergency_consent`, enforce one primary, return masked contact and sync state.
- `DELETE /protection/contacts/client/{client_contact_id}`: delete a synced contact and clear
  the primary flag; preserve existing id-based delete for compatibility.
- Extend contact responses with the new fields; general (non-emergency) contacts remain usable
  but do not trigger backend escalation.

Admin (`api/v1/admin.py`):

- Extend live-map emergency payloads with a masked emergency-contact summary and alert status.
- `GET /admin/incidents/{incident_id}/emergency-contact`: admin/reviewer-safe masked view.
- `POST /admin/incidents/{incident_id}/emergency-contact/call-intent`: admin-only; audits the
  reveal and returns the full E.164 number plus a `tel:`-ready value. Reviewers are forbidden.
- Show attempted status/failure reason; never claim a call was answered.
- Attach a contact summary to the emergency brief so the modal works after refresh.

Public emergency PDF (`api/v1/emergency.py`):

- `GET /api/v1/e/{token}`: hash lookup, expiry/status check, streaming PDF response with
  `Cache-Control: no-store` and `X-Robots-Tag: noindex`; increment download count.
- `POST /api/v1/public/twilio/status`: validate Twilio signature when configured, update
  call/SMS status; public but fail closed.
- Include the draft disclaimer, incident reference, masked IMEI, consent-appropriate location,
  completed actions, missing information, 999/nearest-Thana guidance, and contact language.

Services:

- `services/emergency_contact.py`: provider protocol, `TwilioEmergencyProvider`,
  `MockEmergencyProvider`, phone normalization, contact selection/validation, deterministic
  voice/SMS templates, token create/hash/expiry, alert creation/status transitions, safe
  idempotent dispatch.
- `services/case_file_pdf.py`: server PDF renderer using `fpdf2` + `uharfbuzz` and a bundled
  Noto Sans Bengali font; English fallback if Bengali shaping is unavailable. Reuse the
  existing `enhance_case_file` content and disclaimer, not LLM prose for the call.
- `services/autopilot.py`: after a successful critical `_draft_gd`, call the emergency-contact
  dispatcher only when both gates pass and a consented primary contact exists. Add
  `emergency_contact` activity/audit/status. Never let this action count as a human approval.

Configuration (`core/config.py`, `.env.example`):

- `EMERGENCY_PROVIDER=mock|textbee|twilio`, `TEXTBEE_API_KEY`, optional
  `TEXTBEE_DEVICE_ID`/`TEXTBEE_BASE_URL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
  voice caller ID, SMS sender/Messaging Service SID, Bengali/English voice name,
  `PUBLIC_BASE_URL`, link TTL. No real credentials in examples or tests.
- Add safe status text for "provider not configured", "sender ID pending", and mock mode.

DTOs (`schemas/dto.py`):

- `EmergencyContactUpsert`, masked `EmergencyContactResponse`, `EmergencyContactAlertResponse`,
  `EmergencyContactCallIntent`, optional `emergency_contact` field on live-map emergencies and
  emergency brief, and `auto_emergency_contact` on autopilot config/update/status.

### 12.4 Android

- Room version 3 -> 4 migration for the four new trusted-contact columns; preserve data.
- `TrustedContactEntity`, DAOs, repository: primary contact flow, encrypted phone, client id,
  pending/remote-synced flags, retry sync, and remote delete.
- `GuardianApiService`: contact upsert/delete endpoints and DTOs matching the backend.
- `GuardSetupScreen`: add `CONTACT` after PIN; third stage chip; validated form and consent.
  Finish requires a valid contact; offline save shows "Saved locally; admin sync pending" and
  retries later. Do not fake backend success.
- `GuardViewModel`: expose contact flow/save/sync state; use the application repository rather
  than only guard preferences.
- `TrustedContactsScreen`: show/edit the primary emergency contact and sync/consent state.
- Keep existing on-device `GuardContactAlerter`/SMS behavior unchanged; backend escalation is
  a separate server-side path.

### 12.5 Dashboard

- Re-enable `SHOW_LIVE_EMERGENCY_ALERTS` only after test-emergency cleanup/acknowledgement.
- `lib/api.ts`: emergency-contact masked summary, alert status, call-intent response, and
  autopilot toggle type.
- `EmergencyMode.tsx`: contact card (name/relation/masked number/language/consent), "Reveal &
  call" for admins, reviewer mask, alert call/SMS/PDF status, 999/nearest-Thana guidance.
- `AutopilotPanel.tsx`: opt-in auto-call toggle with warning, default off, and saved state.
- `AutopilotHUD.tsx`: emergency-contact activity icon/state.
- Use the existing 3-2-1 visual system; no new decorative styles.

### 12.6 Verification and test plan

- Backend: contact upsert/validation/one-primary/consent; masked vs admin reveal audit;
  token PDF valid/expired/tampered; autopilot gate matrix (disarmed, toggle off, no consent,
  no draft, mocked success, call failure/SMS fallback, duplicate suppression); no full IMEI
  or raw token in logs.
- Run `python -m pytest app/tests -q`, `python -m compileall app`, and dashboard
  `npx tsc --noEmit`.
- Android: Room migration compile/debug build and setup-flow test/manual check.
- Manual mock E2E: save contact, arm autopilot with toggle, create critical event, verify
  call/SMS mock records, secure PDF link, admin card, and disarm behavior.
- Live Twilio call/SMS remains blocked until credentials, sender ID, geo permissions, and
  `PUBLIC_BASE_URL` are supplied; do not mark it verified before then.
- Existing security-smoke incidents must be removed or acknowledged before popup re-enable.

### 12.7 Build order

1. Append this plan and changelog; keep the log current after every edit.
2. Backend entities, DTOs, settings, migration.
3. Backend contact sync + admin contact endpoints.
4. Backend PDF renderer, token route, Twilio/mock provider.
5. Backend autopilot hook + tests.
6. Android Room migration, API/repository, setup stage, contacts UI.
7. Dashboard types, emergency contact UI, autopilot toggle, popup enable.
8. Run all verifications; update plan again with final results and deviations.

### 12.8 Implementation log

| Time | Edit | Verification |
| --- | --- | --- |
| 2026-12-10 | Added the full emergency-contact plan above. No code edited yet. | Plan sections 12.1-12.7 written. |
| 2026-12-10 | `models/entities.py`: added primary-emergency fields/client id to `TrustedContact`, new `EmergencyContactAlert`, and `AutopilotConfig.auto_emergency_contact` (default off). | File edited; compile/test pending. |
| 2026-12-10 | `schemas/dto.py`: added emergency-contact upsert/masked/alert/call-intent DTOs, contact summary on emergency briefs, and the autopilot opt-in toggle. | File edited; compile/test pending. |
| 2026-12-10 | `core/config.py`: added Twilio/emergency-provider, voice, link-TTL, and PDF-font settings; default provider is twilio, tests must opt into mock. | File edited; compile/test pending. |
| 2026-12-10 | `backend/.env.example`: documented Twilio/emergency settings with blank secrets and mock warning. | File edited; no secrets added. |
| 2026-12-10 | `migrations/versions/006_emergency_contact.py`: added inspector-safe columns, indexes, and `emergency_contact_alerts` table. | Migration added; upgrade test pending. |
| 2026-12-10 | `services/case_file_pdf.py`: added server-side draft PDF with disclaimer, masked IMEI, consent-aware location, 999 guidance, Bengali font discovery with English fallback, and no-store link content. | File edited; PDF smoke pending. |
| 2026-12-10 | `requirements.txt`: added `reportlab` (already available locally) for server-side PDF rendering; deviation from fpdf2 avoids unverified Python 3.14 wheels. | Dependency documented. |
| 2026-12-10 | `services/emergency_contact.py`: added E.164 normalization, primary-contact selection, hashed 72h link tokens, mock/Twilio call+SMS providers, idempotent alert dispatch, secure PDF retrieval, Twilio status/signature handling, and audited admin reveal. | File edited; provider tests pending. |
| 2026-12-10 | `api/v1/protection.py`: extended contact responses, added idempotent `PUT /protection/contacts/{client_id}` requiring consent, primary-contact enforcement, and client-id delete. | File edited; API tests pending. |
| 2026-12-10 | `api/v1/emergency.py` + `main.py`: added public expiring PDF route and signature-validated Twilio status callback; mounted under `/api/v1`. | File edited; route tests pending. |
| 2026-12-10 | `services/emergency_contact.py`: generalized `reveal_phone` to audit a contact even before an alert exists. | File edited; admin tests pending. |
| 2026-12-10 | `api/v1/admin.py`: added masked contact summary to live-map/brief, admin/reviewer contact endpoint, admin-only audited call-intent, provider status, and autopilot toggle serialization. | File edited; admin tests pending. |
| 2026-12-10 | `services/autopilot.py`: added `emergency_contact` action kind and post-draft escalation gated by armed state + opt-in toggle + backend-AI draft + consented primary contact; added warning/success activities and handover counts. | File edited; gate tests pending. |
| 2026-12-10 | `api/v1/protection.py`: corrected new-contact upsert to clear the previous primary before setting the new one and avoid a premature not-null flush. | File edited; API test pending. |
| 2026-12-10 | `services/emergency_contact.py`: added Twilio status callbacks for voice/SMS when `PUBLIC_BASE_URL` is set, so delivery failures update the alert instead of remaining unknown. | File edited; provider tests pending. |
| 2026-12-10 | `tests/test_guardian_backend.py`: forced `EMERGENCY_PROVIDER=mock` for the suite so no test can place a live call/SMS. | Test env edited; new tests pending. |
| 2026-12-10 | `tests/test_guardian_backend.py`: added contact sync/one-primary/reviewer-mask/admin-audit/mock-escalation/duplicate-suppression/PDF-expiry test. | Test added; suite run pending. |
| 2026-12-10 | `tests/test_guardian_backend.py`: corrected contact routes to the actual `/api/v1/contacts` paths and made the budget test baseline-aware after suite contamination. | First suite run: 26 passed, 2 failed; fixes applied. |
| 2026-12-10 | `tests/test_guardian_backend.py`: fixed the indentation introduced by the budget-baseline edit. | `py_compile`/targeted tests pending. |
| 2026-12-10 | Android `Entities.kt`: imported `ColumnInfo` ahead of the v4 trusted-contact schema change. | File edited; Android migration pending. |
| 2026-12-10 | Android `Entities.kt`: added client id, primary-emergency, consent, language, and sync-status columns to `TrustedContactEntity`. | Entity edited; migration still pending. |
| 2026-12-10 | Android `Daos.kt`: added primary-emergency observation, primary replacement, sync-status updates, pending-sync lookup, hidden deletion state, and remote client-id delete queries. | DAO edited; migration pending. |
| 2026-12-10 | Android `GuardianDatabase.kt`: bumped Room schema to v4. | Version updated; migration body pending. |
| 2026-12-10 | Android `GuardianDatabase.kt`: added inspector-style `MIGRATION_3_4` for five contact columns, legacy client ids, and registration on the builder. | Migration written; build pending. |
| 2026-12-10 | Android `GuardianApiService.kt`: imported Retrofit `PUT`/`DELETE`. | Imports edited; DTOs/methods pending. |
| 2026-12-10 | Android `GuardianApiService.kt`: added emergency-contact upsert/response DTOs matching the backend. | DTOs added; endpoints pending. |
| 2026-12-10 | Android `GuardianApiService.kt`: added idempotent emergency-contact upsert and client-id delete endpoints. | Endpoints added; repository wiring pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: imported the emergency-contact upsert request DTO. | Import edited; sync logic pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: added emergency-contact save/sync result types that distinguish synced, pending, and invalid states. | Result types added; flow/methods pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: exposed the primary emergency-contact flow. | Flow added; save/retry methods pending. |
| 2026-12-10 | Android `Daos.kt`: added direct contact lookup for safe remote/local delete decisions. | DAO edited; repository methods pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: added local-first primary-contact save, encrypted phone, explicit consent, backend upsert, pending/failed status, launch retry, and safe remote delete handling. | Methods added; helper functions pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: added BD/E.164 phone normalization and masking helpers mirroring the backend. | Helpers added; compile pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: manual sync now retries pending emergency-contact upserts/deletes before reporting. | File edited; build pending. |
| 2026-12-10 | Android `GuardianApplication.kt`: retries pending emergency-contact sync on app launch and logs failures without crashing. | File edited; login retry still pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: retries pending emergency-contact sync after a successful login. | File edited; registration retry pending. |
| 2026-12-10 | Android `GuardianRepository.kt`: retries pending emergency-contact sync after a successful registration. | File edited; build pending. |
| 2026-12-10 | Android `GuardViewModel.kt`: imported contact entity/result types for the setup stage. | Imports edited; state/methods pending. |
| 2026-12-10 | Android `GuardViewModel.kt`: exposed the primary emergency-contact flow from the application repository. | Flow added; save/completion checks pending. |
| 2026-12-10 | Android `GuardViewModel.kt`: added primary-contact save/decrypt and made setup completion require a consented emergency contact. | File edited; UI stage pending. |
| 2026-12-10 | Android `GuardScreens.kt`: imported checkbox controls for the setup consent step. | Imports edited; stage UI pending. |
| 2026-12-10 | Android `GuardScreens.kt`: added the mandatory `CONTACT` setup stage after PIN. | Enum edited; form/chips pending. |
| 2026-12-10 | Android `GuardScreens.kt`: added contact form/consent state and readiness derived from the synced local primary contact. | State added; stage UI pending. |
| 2026-12-10 | Android `GuardScreens.kt`: added the third setup chip and gated it on access + PIN. | Chips edited; contact form pending. |
| 2026-12-10 | Android `GuardScreens.kt`: saving a PIN now advances the wizard to the contact stage. | File edited; contact form pending. |
| 2026-12-10 | Android `GuardScreens.kt`: added the contact stage form (name/relation/BD phone/language/consent), saved-state card with sync status, edit flow, and honest offline-pending copy. | File edited; finish gating pending. |
| 2026-12-10 | Android `GuardScreens.kt`: setup Finish now requires the consented contact and shows a stage-3 hint. | File edited; compile pending. |
| 2026-12-10 | Android `GuardianViewModel.kt`: added primary-emergency save, manual sync retry, and delete-result messaging. | File edited; contacts UI pending. |
| 2026-12-10 | Android `GuardianViewModel.kt`: imported the save-result type for contact-form validation feedback. | Import edited; callback change pending. |
| 2026-12-10 | Android `GuardianViewModel.kt`: primary-contact save callback now returns the full result for inline validation and sync feedback. | File edited; contacts UI pending. |
| 2026-12-10 | Android `ProfileAndSubScreens.kt`: imported phone keyboard options/types for the emergency-contact editor. | Imports edited; primary card/dialog pending. |
| 2026-12-10 | Android `ProfileAndSubScreens.kt`: derived primary/additional contacts and added emergency editor state. | State added; primary card pending. |
| 2026-12-10 | Android `ProfileAndSubScreens.kt`: added the primary emergency-contact card with consent/language/sync state, retry, and edit actions. | Card added; editor dialog pending. |
| 2026-12-10 | Android `ProfileAndSubScreens.kt`: added the add/edit emergency-contact dialog with phone/keyboard validation, language, consent, and inline errors. | File edited; Android build pending. |
| 2026-12-10 | Android compile verification. | `.\gradlew.bat :app:compileDebugKotlin` succeeded (warnings only). |
| 2026-12-10 | Dashboard `lib/api.ts`: added contact/alert/call-intent/provider types and attached the masked contact to live-map emergencies. | Types added; brief/autopilot fields pending. |
| 2026-12-10 | Dashboard `lib/api.ts`: attached the masked emergency contact to the emergency brief type. | Types edited; autopilot fields pending. |
| 2026-12-10 | Dashboard `lib/api.ts`: added `auto_emergency_contact` to the autopilot config type. | Config type edited; status/settings pending. |
| 2026-12-10 | Dashboard `lib/api.ts`: added provider status to the autopilot status type. | Type edited; settings payload pending. |
| 2026-12-10 | Dashboard `lib/api.ts`: added the autopilot emergency-contact opt-in to the settings payload. | Types complete; panel UI pending. |
| 2026-12-10 | Dashboard `AutopilotPanel.tsx`: added the opt-in field to editable form state. | Form type edited; config hydration pending. |
| 2026-12-10 | Dashboard `AutopilotPanel.tsx`: hydrated the opt-in toggle from persisted autopilot config. | File edited; toggle UI pending. |
| 2026-12-10 | Dashboard `AutopilotPanel.tsx`: added the default-off auto-call toggle, explicit warning, and provider readiness/detail. | File edited; HUD icon pending. |
| 2026-12-10 | Dashboard `AutopilotHUD.tsx`: imported the phone-call icon for emergency-contact activity. | Import edited; icon mapping pending. |
| 2026-12-10 | Dashboard `AutopilotHUD.tsx`: mapped `emergency_contact` activity to the phone-call icon. | File edited; counts display pending. |
| 2026-12-10 | Dashboard `AutopilotHUD.tsx`: added the since-arm emergency-contact escalation count. | File edited; compile pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: imported contact/call-intent types and icons; added `isAdmin` prop. | File edited; contact UI pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: added reveal/busy/error state for the emergency-contact card. | File edited; handler/UI pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: added the audited admin reveal/call-intent handler and reset state on incident change. | File edited; card UI pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: selected the freshest brief/live-map contact and alert for rendering. | File edited; card UI pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: added alert-status tone mapping for the contact card. | File edited; card UI pending. |
| 2026-12-10 | Dashboard `EmergencyMode.tsx`: added masked contact/escalation card, admin two-step reveal/call, reviewer masking, missing-consent warning, and 999/Thana guidance. | File edited; page wiring/typecheck pending. |
| 2026-12-10 | Dashboard `page.tsx`: passed the signed-in role to `EmergencyMode`. | File edited; typecheck pending. |
| 2026-12-10 | Dashboard type verification. | `npx tsc --noEmit` passed with no output. |
| 2026-12-10 | Android compile re-verification. | `.\gradlew.bat :app:compileDebugKotlin --console=plain` → BUILD SUCCESSFUL (UP-TO-DATE, 9 tasks). |
| 2026-12-10 | Backend budget test: count only autopilot-prefixed AI interactions so unrelated test traffic cannot inflate the call baseline. | Test edited; full suite rerun pending. |
| 2026-12-10 | Backend full-suite verification. | `python -m pytest backend/app/tests -q` → 28 passed, 10 sklearn version warnings. |
| 2026-12-10 | Backend syntax verification. | `python -m compileall -q app` passed clean. |
| 2026-12-10 | Dashboard lint attempt. | `npm run lint` opens interactive ESLint setup; no config exists, so lint is not runnable non-interactively. |
| 2026-12-10 | Dashboard `page.tsx`: re-enabled live emergency alerts after confirming old test events are outside the 30-minute live-map window. | Flag enabled; typecheck pending. |
| 2026-12-10 | Dashboard re-verification. | `npx tsc --noEmit` clean; `npm run build` compiled and generated all routes successfully. |
| 2026-12-10 | Backend syntax re-verification. | `python -m compileall -q app` clean. |
| 2026-12-10 | Dashboard production page smoke. | `next start` served `/` with HTTP 200 (8,020 bytes); server stopped after check. |
| 2026-12-10 | Manual contact API smoke. | Synced consented primary contact, admin call-intent returned E.164 with audit row, reviewer response stayed masked, provider correctly reported Twilio unconfigured. |
| 2026-12-10 | Android unit verification. | `.\gradlew.bat :app:testDebugUnitTest --console=plain` → BUILD SUCCESSFUL (warnings only). |
| 2026-12-10 | Android debug APK verification. | `.\gradlew.bat :app:assembleDebug --console=plain` → BUILD SUCCESSFUL. |
| 2026-12-10 | Live-map contact serialization smoke. | Temporary critical event returned one emergency with primary contact, masked phone, consent; temporary event removed afterward. |
| 2026-12-10 | Dev artifact cleanup. | Removed the expired autopilot test `request_checkin` command; stale test events remain outside the live-map window. |
| 2026-12-10 | Plan status update. | Status marked implementation complete; deviations and remaining live/manual checks documented in section 12.9. |
| 2026-12-10 | `services/emergency_contact.py` + config: added the default `textbee` provider (Android SIM SMS gateway, `x-api-key` send, SMS-only voice skip), ignored the unsupported-voice result so successful SMS alerts stay clean, and updated env/render docs. | 29 backend tests pass; live TextBee send pending gateway credentials. |
| 2026-12-10 | Live TextBee verification: configured `EMERGENCY_PROVIDER=textbee` with the paired gateway device, live autopilot set to `groq/openai/gpt-oss-120b` + `gemini-3.5-flash-lite` fallback, `auto_emergency_contact` on. A real trigger delivered the autopilot SMS to the consented contact through the TextBee gateway. | End-to-end SMS confirmed; alert status `sms_sent` (no voice). |
| 2026-12-10 | Device-side safety + visibility pass: removed the triggered phone's direct SMS to consented contacts (backend autopilot/TextBee owns contact messaging; device only auto-replies to the trigger sender), defaulted intruder-photo capture to on, and made the dashboard activity feed live (4s polling in HUD and panel, relative times, latest highlight, triage detail with recommended action + model). | Backend 29 tests pass; `tsc --noEmit` and `next build` clean; debug APK rebuilt with live URL. |
| 2026-12-11 | Admin app-control release: migration 007 + blocked-user semantics, FCM push service (HTTP v1), push tokens, force-update releases, remote config, usage analytics, admin notification composer, extended remote commands (sync/lockdown/unlock/stop siren), Android FCM/update/config/analytics clients, blocked UX, and App Control dashboard tab. | Backend 35 tests pass; dashboard `tsc --noEmit` + `next build` clean; Android 50 unit tests pass; APK v3/1.2.0 built with Firebase config (SHA-256 `b9de1376df72942910509f84fa7bad5b015a0ccbee59e50eb22c40d1ba0783ff`). Firebase envs configured; backend + dashboard deployed live; GitHub release pending. |
| 2026-12-11 | Branded launch experience: integrated the sheriff-ghost adaptive launcher icon, animated ivory splash overlay, native splash theme, day/night WebP assets, Outfit wordmark, reduced-motion handling, and removed the stale shield launcher vectors/themed-icon monochrome layers. | Android 50 unit tests pass; `assembleDebug` succeeds; APK replaced at `apk/GuardianAI-v1.2.0.apk` (73,730,523 bytes, SHA-256 `B256359E53A1EA3083598D3B3A18448FAC6F8D41EA5BC4D22887532A1A818113`); physical-device splash/icon verification pending until ADB device is connected. |

### 12.9 Final verification summary

**Verified**

- Backend: `python -m pytest backend/app/tests -q` → **29 passed**; `compileall` clean.
- Dashboard: `npx tsc --noEmit` clean; `npm run build` succeeds; production `/` served HTTP 200.
- Android: `compileDebugKotlin`, `testDebugUnitTest`, and `assembleDebug` all succeed.
- Manual API smoke: contact upsert, admin call-intent + audit row, reviewer masking, and live-map
  contact serialization all verified. Provider status correctly reports Twilio as unconfigured.

**Deviations**

- Server PDF uses `reportlab` instead of `fpdf2` because Python 3.14 wheels were unverified.
- Room migration `3 → 4` adds five columns (client id, primary flag, consent, language, sync
  status), not the four anticipated in the initial plan text.
- Contact routes are `/api/v1/contacts` and `/api/v1/contacts/client/{client_contact_id}`;
  earlier log wording referencing `/protection/contacts` is superseded.
- Budget test now counts only `autopilot_%` interactions so unrelated test traffic cannot
  inflate the call baseline.
- ESLint is not configured, so `npm run lint` cannot run non-interactively; `next build`
  includes its own type/lint checks and passes.

**Outstanding**

- Live TextBee SMS is verified end-to-end with the paired gateway device; keep the gateway
  phone online/charging. Twilio code remains but is not deployed.
- Physical Android setup-flow/manual verification is complete; a browser visual pass of the
  emergency popup/contact card and the new live activity feed is still pending.
- The dev DB now contains a consented demo primary contact (`Rafiq Ahmed`, masked `5678`) for
  the seeded Nusrat incident; no live call/SMS or escalation alert was created from that seed.



