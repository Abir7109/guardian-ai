# Guardian Admin Control — Deep Plan and Build Tracker

> Status: **Phase 2 complete; Phase 3 next** (Phase 1 backend/dashboard core complete; `guard_commands` push tracking deferred; live FCM pending `google-services.json`)
> Owner: Guardian AI
> App name: **Guardian Admin Control**
> App package: `com.aistudio.guardianai.admin`
> App module: `admin-app/` (Phase 2 security shell implemented; debug build + unit tests passing)
> Backend base: `backend/` (FastAPI, SQLAlchemy, Alembic)
> Last updated: 2027-01-02

This file is the single source of truth for the Guardian Admin Control mobile app. It is updated after every code change.

---

## 1. Decisions and Scope

### Confirmed / working defaults

1. Backend, web dashboard, and Guardian user-app changes are allowed where this plan requires them.
2. The admin Android app uses the same Firebase project as Guardian, with package `com.aistudio.guardianai.admin`. Push can be built optional until `google-services.json` is supplied.
3. Admin app lives as a new `:admin-app` module inside this repository.
4. Roles: `super_admin`, `admin`, future `operator` (dispatcher), and `reviewer` (read-only/auditor). Existing first admin becomes `super_admin`.
5. Strong biometrics are mandatory for step-up actions. Initial login uses email + password + TOTP; daily use relies on fingerprint/strong biometrics bound to an Android Keystore key. Recovery uses one-time recovery codes plus an audited server recovery CLI.
6. Admin-created users receive a one-time temporary credential and must change their password. This requires a small update to the Guardian user app.
7. APK releases remain URL-based (`apk_url`, SHA-256, metadata). Binary upload requires object storage and is out of scope unless explicitly requested later.
8. Delivery is phased. A usable operations MVP is reached after Phase 3.

### Product goal

Guardian Admin Control is a phone-first privileged operations console for Guardian AI. It lets an authorized human admin control the system deeply and safely:

- Onboard, edit, block, restore, delete and purge users.
- Control Guard devices: commands, lockdowns, siren stop, geofence monitoring, location trails, diagnostics.
- Operate alerts and incidents: acknowledge, assign, escalate, execute playbooks, communicate, broadcast and export reports.
- Control the Guardian APK: releases, staged rollout, remote config, versioned config and kill switches.
- Govern AI: Autopilot, action approvals, budgets, knowledge lifecycle, health monitoring and kill switches.
- Administer the admin team: roles, permissions, MFA, device enrollment, sessions, approvals and audit.

### Non-goals and hard limits

- No remote OS unlock, factory reset, private message access, or silent camera/mic activation. Only features implemented by the Guardian app and allowed by Android can be commanded.
- No silent impersonation of users; use audited read-only support views instead.
- No single-factor biometric login. A fingerprint is local; remote authentication must bind the biometric to a hardware-held key and server-issued challenges.
- No fake offline controls. Writes require the server; cached reads are clearly marked stale.
- No automatic external AI actions outside approval locks (paid fallback and automatic location ping remain locked off).

---

## 2. Threat Model and Security Principles

1. **Phone theft / unlocked-device attacker:** app lock with strong biometric, FLAG_SECURE, encrypted local storage, per-action step-up, no destructive notification actions.
2. **Stolen password / phishing:** mandatory TOTP MFA for admin login, device-bound key, login/new-device alerts, rate limiting, generic error messages.
3. **Stolen refresh token:** server-side sessions, rotating refresh tokens, reuse detection, device binding, immediate revocation.
4. **Malicious/compromised admin device:** device registration + attestation signals, step-up signatures, device approval, audit trail, remote revocation.
5. **Replay / parameter-tampering:** step-up challenge includes action, target, canonical body hash, nonce and expiry, consumed once server-side.
6. **Malicious admin / insider risk:** RBAC, dual control for highest-risk actions, last-super-admin protection, immutable hash-chained audit, reasons on destructive actions.
7. **Lost alert:** persistent notifications, acknowledgement/SLA escalation, optional SMS fallback, notification self-test.
8. **Data leak on lockscreen:** data-only FCM payloads with no PII; generic public notification; detailed content only after unlock.
9. **Backend compromise or bug:** server-side permission checks, server-side phrase enforcement for release/siren, no trust in client dialogs.

---

## 3. Authentication and Privileged Access Architecture

### 3.1 Current gaps (audited)

- `backend/app/core/security.py` issues stateless JWTs (access ~60 min, refresh ~14 days) with no admin session record, no rotation/reuse detection, no server-side logout/revocation, and no device binding.
- `backend/app/api/v1/auth.py` has no admin MFA or device enrollment. `forgot-password` is a stub that only records audit.
- Roles are only `user`, `reviewer`, `admin`; routes use ad-hoc `require_roles(...)` checks.
- `backend/app/models/entities.py` `AdminAlert` has one global `read_at`; no per-admin acknowledgement.
- Audit records capture IP/user-agent via `request_context.py`, but no session/device ID and no tamper evidence.
- No admin push devices, push outbox, approvals, geofences, location history, or admin notes/tags.

### 3.2 First login and device enrollment

1. Admin signs in with email + password + TOTP (6 digits, 30s, separate authenticator app).
2. TOTP enrollment generates encrypted secret + provisioning URI; 10 single-use recovery codes are shown once and stored hashed.
3. App generates a non-exportable EC P-256 key in Android Keystore:
   - purpose SIGN, SHA-256; `setUserAuthenticationRequired(true)`
   - per-use strong biometric authorization; `setInvalidatedByBiometricEnrollment(true)`
   - `setUnlockedDeviceRequired(true)`; StrongBox preferred, TEE fallback.
4. Admin confirms strong biometric (`BIOMETRIC_STRONG`) via `BiometricPrompt` with `CryptoObject(Signature)`; the signature over a server enrollment challenge registers the device public key and metadata.
5. Additional/new admin device enrollment notifies existing admins and requires approval when another active admin exists. First-device bootstrap is allowed after password + TOTP.
6. Lost-device recovery: password + TOTP/recovery code -> revoke old devices/sessions -> enroll new fingerprint device. Server recovery CLI exists for single-admin bootstrap/break-glass and is audited.

Android API note: `BiometricPrompt` cannot force fingerprint over other Class 3 biometrics. We require `BIOMETRIC_STRONG` (Class 3) and reject weak biometrics and device-credential/PIN fallback for sensitive writes.

### 3.3 Daily unlock

- App locks on launch, after ~2 minutes in background (configurable), and immediately for sensitive screens when backgrounded.
- Unlock prompts strong biometric and signs a fresh server nonce with the enrolled device key. Server confirms the device/session is active.
- Offline unlock: read-only cached summaries only, marked stale; writes disabled.
- Failure fallback is full re-login (password + TOTP/recovery), never local PIN for sensitive operations.
- FLAG_SECURE by default; hide content in recents; sensitive clipboard flagged/cleared; `allowBackup=false`.

### 3.4 Server-side sessions

- New `auth_sessions` table: admin user, admin device, refresh token hash, token family, created/last-used/idle/absolute expiry, IP, user-agent, revoked reason.
- Admin access tokens 10–15 minutes; rotating refresh tokens; reuse detection revokes the whole family.
- Admin absolute session lifetime 12 hours; server idle timeout 15–30 minutes; app background lock ~2 minutes.
- `auth_epoch`/`token_version` on `User` invalidates legacy tokens immediately after block, password reset, logout-all, role change or device revocation.
- Admin endpoints verify live session + permissions on every request.
- Web dashboard tokens must migrate to the session contract; update the dashboard in the same phase as backend enforcement.

### 3.5 Per-action step-up

High-risk actions are not protected by a client-side dialog:

1. App submits the action request without proof.
2. Server validates permission and returns HTTP 428 with a step-up challenge: challenge ID, nonce, action ID, target, SHA-256 of exact request body, 60s expiry. The action is not executed.
3. App displays consequence preview, then prompts strong biometric and signs the canonical challenge using the Keystore key.
4. App retries the identical request with `X-Admin-Device-Id` and `X-Admin-Step-Up: <assertion>`.
5. Server verifies signature with registered public key, challenge unused/unexpired, action/target/body hash match, session/device active; consumes challenge, executes, audits.

This prevents replay, target swapping, and bypassing the prompt by modifying the app. Enforcement applies to all clients.

### 3.6 Risk tiers

| Tier | Examples | Required protection |
|---|---|---|
| Read | Dashboards, lists, incident detail, masked user view | Fingerprint-unlocked app session |
| Normal write | Acknowledge alert, internal note, assign incident, saved filter | Unlocked session + audit |
| Sensitive | Engage/end lockdown, stop siren, cancel queued lockdown, location ping, block/unblock user, force logout, arm/disarm autopilot, publish release, update config, targeted push, revoke admin device | Per-action fingerprint step-up; reason/preview; server-enforced |
| Critical | Permanent purge, admin create/role/MFA reset, broadcast to all, release-all lockdowns, global kill switches, delete guard device | Step-up + typed confirmation + second-admin approval when another admin exists; last-super-admin protection |

`end_lockdown` and `stop_siren` also require a server-validated typed confirmation phrase.

### 3.7 Hardening

- Admin passwords: 12+ characters/passphrase, common-password blocklist, no forced periodic expiry, generic errors.
- Persistent DB-backed login/TOTP/step-up rate limits and lockout; current in-memory limiter resets on restart.
- TOTP replay prevention (`last_used_step`), encrypted secret, hashed recovery codes.
- Key attestation plus Play Integrity as risk signals; show hardware-backed status; optional release hard-block on failed basic integrity.
- On new admin login/device/recovery: alert existing admins; revoke all sessions on recovery.
- Server cannot read fingerprint data; security relies on Android Keystore key usage constraints and optional attestation.

---

## 4. Authorization, Dual Control, Audit

### 4.1 Permission-based RBAC

Replace route-by-route role strings with a permission catalog and server-enforced dependency (`require_permission("...")`). Roles:

- `super_admin`: everything, admin management, security policies, global kill switches, permanent purge, admin device approval. First existing admin migrates to `super_admin`.
- `admin`: users, Guard controls, lockdown, incidents, app control, Autopilot, broadcasts within thresholds; cannot manage admins/security policy.
- `operator` (future dispatcher): alerts, incidents, assignment, check-in/location requests, safe Guard commands; no release, purge, or admin management.
- `reviewer`/auditor: read-only, incident review, audit/log access; no destructive commands or lockdown.
- `user`: Guardian APK accounts.

Guards: cannot block/demote/delete self; last active `super_admin` is protected. UI hides unavailable actions; server enforces.

### 4.2 Two-person approval

- `approval_requests`: action, canonical payload hash, reason, requester, status, expiry, approver, timestamps.
- Requester cannot approve. Eligible second admin receives push, reviews exact canonical action, approves with step-up. Approval executes through a shared service and is audited.
- Single-admin deployments fall back to step-up + typed confirmation so the system stays usable.
- Critical actions covered: permanent purge, admin create/role/MFA reset, broadcast to all, release-all lockdowns, global kill switches, new admin device approval.
- Lockdown release is exempt from second-admin approval because of emergency risk; it still requires step-up, reason and typed phrase.

### 4.3 Audit integrity

- Extend audit details with session ID, admin device ID, request ID, explicit reason.
- Add `prev_hash`/`entry_hash` hash chain on `audit_logs`; append-only behavior; CSV/JSON export; optional external chain anchor.
- Audit sensitive reads/reveals, exports, acknowledgements, step-ups, device enroll/revoke, approvals, failed auth, commands and broadcasts.
- Separate auth/security events from operational audit where useful.
- Purge/pseudonymise PII in audit under retention policy.

---

## 5. Core Feature Specification

### 5.1 User lifecycle

Current gaps: no admin create/edit/detail/filter; list returns all non-deleted users; admin delete hard-purges immediately; guard-device delete deletes owner; no sessions/login history/force logout; forgot-password is a stub.

Required features:

- **Create user:** full name, email, phone, language, district; server-generated one-time temporary password shown once; `must_change_password`; expiry; audit. Creating admins only by `super_admin` + approval. Guardian user app must support forced password change.
- **Search/filter/paginate/segments:** role, status, district, language, last login, Guard presence, app version, blocked/deleted, created date.
- **User detail tabs:** profile, devices, Guard devices, incidents, notes/tags, usage, notifications, sessions, login history, audit.
- **Edit profile:** name, phone, language, district; reason required. Email/password changes are separate and revoke sessions.
- **Block/suspend:** temporary with expiry or indefinite; reason code + note; immediate session invalidation; unblock; automatic expiry.
- **Soft delete / restore / purge:** soft-delete -> 30-day restore window -> explicit permanent purge with typed confirmation, step-up, optional second-admin approval and purge report. Replace immediate hard delete in admin app.
- **Sessions/recovery:** list sessions/devices, revoke one/all, force logout, reset password/temp credential, unlock account; login history.
- **Direct message:** targeted push/in-app admin message with delivery history.
- **PII protection:** masked email/phone/IMEI by default; Reveal requires step-up and is audited; sensitive clipboard flagged; sensitive screens protected.
- **Bulk actions:** block/unblock/tag/export selected users with summary + partial results; never bulk purge.
- **Export:** account data JSON/ZIP for compliance.
- **No impersonation:** read-only support view only.

### 5.2 Guard devices, commands, lockdown

Existing commands: `request_checkin`, `request_location_ping`, `sync_now`, `engage_lockdown`, `end_lockdown`, `stop_siren`.

Required features:

- **Command lifecycle:** queued -> push sent -> delivered -> acknowledged -> result/failed/expired/cancelled, with actor, reason, timestamps, push result. Retry push, resend, cancel pending.
- **Command catalog:** existing commands plus Guardian-app additions: remote arm/disarm, test siren, diagnostics/config sync, consent-gated evidence capture during active alarms. No impossible OS-level controls.
- **Lockdown Command Center:** distinguish cancel queued lockdown from end active lockdown; preview consequences; step-up; reason; release/siren stop with typed phrase; notify emergency contacts of release; alert logs and command timeline.
- **Release all lockdowns:** explicit affected list, typed count/phrase, step-up; no generic hidden button.
- **Device detail:** state timeline, permissions, battery/network, app version, push readiness, uninstall suspicion reason, owner, emergency contacts, command history, latest location/freshness.
- **Geofences:** circle/polygon zones, enter/exit rules, per-device/groups, server-side evaluation from consent-based updates, alerts, quiet hours.
- **Location history:** stored points only under sharing/armed/incident/lockdown policy; trail playback with timestamps, accuracy, source; retention and deletion.
- **Device groups/tags/segments:** target commands, geofences, broadcasts.
- **Delete-device fix:** removes device + telemetry/commands only; explicit separate user purge; critical confirmation.

### 5.3 Alerts, incident operations, broadcasts

- **Per-admin receipts:** unread/read/acknowledged with actor/timestamp; keep web dashboard compatibility.
- **Critical escalation:** no acknowledgement within configured SLA -> re-alert all admins, optional SMS fallback via TextBee to admin phone, persistent notification until acknowledged.
- **Triage:** assign owner, status, snooze non-critical, severity/category filters, bulk read, dedupe/group bursts.
- **Playbooks:** built-in runbooks for lockdown, suspected uninstall, guard shutdown/dark device, emergency-contact failure; checklist items with timestamps/actor.
- **On-call / handover:** duty admin, handover note with open incidents/alerts/commands, sign-off.
- **Incident workspace:** assignee, comments/notes, watchers, unified timeline, links to user/device, merge duplicates, PDF/CSV export.
- **Broadcasts:** existing all/user/device plus segments (district, armed state, app version, group), bilingual templates, test send, recipient estimate, scheduling, delivery/ack stats, approval threshold, unsend.
- **Reports:** daily operations digest, incident report, alert response SLA report, audit export.

### 5.4 App control, AI, knowledge, health

- **Releases:** staged rollout %, channel (stable/beta), forced update, minimum version, schedule, SHA-256, deactivate/rollback, history; URL-based APK.
- **Remote config:** history, diff preview, scheduled activation, rollback, validation, audit.
- **Autopilot:** step-up arm/disarm with reason; AI action approval queue; dry run/observe; budgets/time windows; kill switch; setting history.
- **Knowledge:** draft/review/publish, re-verification reminders, impact preview.
- **AI health:** provider status, fallback rate, latency/cost, recent failures with PII redaction, kill switches.
- **Device logs:** live tail, filters, export, retention, clear with audit.
- **System health:** FCM credentials/push backlog, TextBee/SMS status, AI providers, engine heartbeats, DB latency, failed queue retries, safe kill switches.

### 5.5 Notification pipeline

- `admin_devices` FCM registry, `admin_push_outbox` transactional outbox written by `record_admin_alert`.
- Background push engine drains outbox every ~3s; filters active devices/category prefs; suppresses origin device; deactivates invalid tokens; retries transient failures.
- Privacy-safe data payload: `type=admin_alert`, `alert_id`, `category`, `severity`, resource identifiers, generic title/body; app fetches details after auth.
- New event triggers: user registered, account deleted by owner, lockdown queued, lockdown confirmed, lockdown ended, existing uninstall/shutdown/dark alerts, existing AdminAlerts.
- Client channels: Emergency (HIGH), Device alerts (HIGH), Users (DEFAULT), General (LOW). Critical notifications persistent until acknowledged; optional full-screen intent only with user-granted special access (Android 14+ restriction); never put release/siren actions on lock screen.
- Onboarding self-test: notification permission, channel state, FCM token, server test push, OEM battery guidance.
- FCM primary; foreground poll 10–12s; WorkManager fallback; optional future SSE/WebSocket.

---

## 6. Backend Data Model and API Additions

### 6.1 New tables

- `auth_sessions`
- `admin_devices`
- `admin_mfa_credentials`
- `admin_recovery_codes`
- `step_up_challenges`
- `approval_requests`
- `admin_push_outbox`
- `alert_receipts`
- `geofences`
- `guard_location_history`
- `user_notes`
- `config_history`

### 6.2 Extended tables

- `users`: `auth_epoch`, `must_change_password`, `blocked_until`, `last_login_at`, `deleted_by`, `purge_after`, lockout fields.
- `guard_commands`: priority, delivery attempts, approval link, richer status/result.
- `admin_alerts`: push linkage (per-admin state via receipts).
- `audit_logs`: hash chain, request/session/device IDs.
- `app_releases`: channel, rollout, forced update, schedule, actor.

### 6.3 API groups to add

- **Admin auth:** admin login + TOTP, TOTP setup/verify, recovery, refresh, logout, sessions list/revoke/revoke-all, device enrollment challenge/register/approve/list/revoke, step-up challenge/verify.
- **Users:** paginated/searchable list, create, detail, edit, temporary block, restore, soft delete, purge, sessions, login history, reset credential, reveal PII, notes/tags, export, direct message.
- **Guard:** device detail, command catalog, step-up-protected command creation, cancel/retry/resend, batch command, geofence CRUD, location history, groups/tags.
- **Operations:** alert receipts/ack/assign/snooze, approvals inbox/decide, incident assignment/comments/playbook, reports/export.
- **App/AI/System:** release rollout fields, config history/rollback, broadcast segments/estimate/approvals, system health, kill switches, admin management.

### 6.4 Backend fixes

- Guard-device deletion must never delete the owner account.
- Admin user deletion must be soft delete + restore + explicit purge.
- Replace stateless admin auth with revocable sessions and step-up verification.
- Persistent account-aware auth rate limiting.
- Server-enforce typed confirmation phrases and reasons for release/siren.
- Central permission checks; clarify reviewer/operator capabilities.
- Account-deleted-by-owner admin alert.
- Background retention jobs (sessions, challenges, purge grace, logs, location points).

---

## 7. Android App Architecture

- New `:admin-app` module, package `com.aistudio.guardianai.admin`, app name Guardian Admin Control; compile/target 36, minSdk 24 matching Guardian.
- Kotlin 2.2.10, Compose BOM 2024.09.00, Material 3, Navigation Compose, Retrofit/Moshi/OkHttp, Room, DataStore, WorkManager, Firebase Messaging, Coil, manual DI container; add `androidx.biometric`, osmdroid, Play Integrity, ZXing core for TOTP QR.
- Light-only Guardian theme: exact palette (WarmIvory `#F8F3E7`, SoftCreamSurface `#FCF9F2`, CreamFieldSurface `#F3EDE0`, ButterYellow `#F4DF72`, PastelPink `#EFB9D8`, SageGreen `#A9B77D`, PowderBlue `#AFC5E8`, SoftCharcoal `#242322`, WarmCoral `#C85B45`), Outfit + Nunito, 16/24/30/36dp shapes, GuardianCard style, floating charcoal dock.
- Phone dock: Home, Incidents, Guard, More; alerts bell with badge; tablet rail >=600dp, expanded grouped rail >=840dp.
- Screens: auth/TOTP setup/device enrollment/app lock; Home command center; Alerts; Incidents; Guard fleet/map/device detail; Lockdown Command Center; Users + detail; Broadcast; App Control; Autopilot/approvals; Knowledge; AI Health; Approvals; Admin management/devices/sessions; Audit; System Health; Logs; Settings.
- Action pattern: preview consequences -> reason -> typed phrase (when required) -> fingerprint step-up -> show command/audit ID.
- Storage: Keystore EC signing key + AES-GCM for tokens/prefs; encrypted Room cache (SQLCipher) if PII cached; clear on logout/revoke; `allowBackup=false`; R8.
- Offline: cached read-only summaries with age; no destructive offline actions; drafts only.
- Tests: backend pytest for sessions/step-up/approvals/permissions/triggers; Android unit tests for signing/canonicalization; MockWebServer; biometric gate fakes; physical-device E2E with Guardian app.

---

## 8. Delivery Phases

### Phase 0 — Decisions and prerequisites — COMPLETE (working defaults accepted)
- [x] Deep plan accepted in principle.
- [x] Plan file created.
- [ ] Register admin Android app in Firebase and provide `google-services.json`.
- [x] Create/confirm test admin accounts on Render. (`admin@guardianai.app` verified as active `super_admin` on the production Neon database; generated credential stored only in gitignored `admin-credentials.local`.)

### Phase 1 — Backend identity foundation — COMPLETE (core; `guard_commands` push-tracking fields deferred)
- [x] Auth session model + migration + server-side revocation/rotation.
- [x] TOTP MFA credentials/recovery codes + endpoints.
- [x] Admin device registration with public key + activation challenge.
- [x] Step-up challenge/verify dependency with action/body hash binding.
- [x] Permission catalog and `super_admin` migration/bootstrap.
- [x] Persistent auth rate limiting/lockout.
- [x] Admin push devices + transactional outbox + push engine.
- [x] Event triggers: registration, account delete, lockdown queued/confirmed/ended.
- [x] Fix guard-device delete owner purge.
- [x] Admin user soft-delete/restore/purge flow (minimum backend support).
- [x] Tests for all above; baseline suite remains green.
- [x] Web dashboard compatibility for `super_admin`, `operator`, and deleted-account lifecycle.

### Phase 2 — App security shell + push — COMPLETE (code; live FCM pending `google-services.json`)
- [x] Create `:admin-app` module, theme, Gradle config.
- [x] Login + TOTP enrollment + encrypted session storage.
- [x] Keystore key + BiometricPrompt enrollment/unlock + app lock.
- [x] FCM registration, channels, notification handler, self-test (local permission/channel notification; live FCM needs `google-services.json`, no server test-push endpoint yet).
- [x] Home, Alerts inbox, settings skeleton.
- Phase 2 notes: unlock signs a local Keystore challenge and validates the session via `/me` because the backend currently exposes step-up challenges but no dedicated daily-unlock challenge endpoint. Notification self-test posts a local test notification and reports permission/channel/registration status; live delivery requires Firebase configuration and a physical/emulator device test.

### Phase 3 — Core operations MVP — IMPLEMENTED (core; deferred items noted)
- [x] Guard fleet, device detail, command create/cancel flows, Lockdown Command Center.
- [x] Live map (osmdroid) with linked device/incident panels.
- [x] Users list/detail, sessions/revoke/revoke-all, login history, usage, role/block/unblock/soft-delete/restore/purge.
- [x] Incidents list/detail and reviewer transitions.
- [x] Alerts read/read-all and bell/dock/deep-link wiring.
- [ ] Deferred: alert/incident acknowledgment receipts, user create/edit/credential reset/PII reveal/notes/tags/direct message/export/bulk, guard device delete UI/catalog/batch/resend/release-all, server-side purge typed phrase/step-up/approval, adaptive tablet rails.
- Phase 3 notes: Guard typed confirmation is enforced server-side for `end_lockdown` (`END LOCKDOWN`) and `stop_siren` (`STOP SIREN`) only for revocable admin-app sessions; legacy stateless dashboard tokens remain exempt. `engage_lockdown` has reason + step-up but no typed phrase. Purge UI validates `PURGE <email>` client-side only; backend purge is `super_admin`-gated but has no purge phrase, step-up, or second-admin approval yet. Live-map tiles cache under `context.cacheDir/osmdroid`. The floating bottom dock is used at all widths; adaptive tablet rails are deferred. Physical/emulator runtime verification of step-up, map rendering, and FCM remains pending.

### Phase 4 — Advanced operations and governance
- [ ] Dual-control approvals.
- [ ] Geofences and location history.
- [ ] Playbooks, SLA escalation, on-call/handover.
- [ ] Broadcasts segments/templates/approval.
- [ ] Hash-chained audit, reports, admin management/devices, system health.

### Phase 5 — App control, AI governance, polish
- [ ] Staged releases, config history/rollback, kill switches.
- [ ] AI proposals/approval queue, knowledge workflow, AI health.
- [ ] Realtime stream, offline/tablet polish, diagnostics self-test.

### Phase 6 — Hardening and release
- [ ] Play Integrity/key attestation, MASVS checklist, security tests.
- [ ] Signed release APK, E2E with physical Guardian device.

---

## 9. Phase 1 Build Checklist (detailed)

1. Migration `033_admin_control_foundation` (split if needed):
   - [x] `users` new columns implemented: `auth_epoch`, `must_change_password`, `last_login_at`, `deleted_by_user_id`, `purge_after` (`blocked_until` deferred; temporary auth lockout uses `auth_throttles`).
   - [x] `admin_devices`, `auth_sessions`, `admin_mfa_credentials`, `admin_recovery_codes`, `step_up_challenges`, `admin_push_outbox`, `auth_throttles`.
   - [ ] `guard_commands` delivery/push tracking fields (minimal) — deferred; FCM wake-up uses existing sync path.
   - [x] `admin_alerts` push state via outbox only (no breaking change).
2. Models and schemas.
3. Auth services:
   - [x] TOTP implementation (stdlib hmac; no new dependency).
   - [x] recovery code hashing/verification.
   - [x] session creation/rotation/revocation.
   - [x] device enrollment challenge + signature verification (ECDSA P-256).
   - [x] step-up challenge/verify.
4. Admin auth API:
   - [x] `POST /api/v1/admin/auth/login` (password + TOTP required).
   - [x] `POST /api/v1/admin/auth/mfa/setup`, `/mfa/verify` (bootstrap flow).
   - [x] `POST /api/v1/admin/auth/devices/enroll/start`, `/devices/enroll/complete`.
   - [x] `POST /api/v1/admin/auth/refresh`, `/logout`, `/logout-all`; `GET /sessions`; `DELETE /sessions/{session_id}` revoke.
   - [x] `GET /api/v1/admin/auth/devices`; `POST /devices/{id}/push-token`; `DELETE /devices/{id}`.
   - [x] step-up 428 response contract documented.
5. Push:
   - [x] outbox written by `record_admin_alert`.
   - [x] `admin_push_engine` started in lifespan.
   - [x] FCM payload safe and category filters.
6. Events:
   - [x] `auth.register` -> `user_registration` alert.
   - [x] `DELETE /users/me` -> `account_deleted` alert.
   - [x] lockdown queued/confirmed/ended.
7. Fixes:
   - [x] guard-device delete no owner purge.
   - [x] admin delete soft delete + restore + explicit purge endpoints.
   - [x] central permission utility and `super_admin` support.
8. Tests:
   - [x] test admin MFA/session/device registration/step-up rejection+success.
   - [x] test registration/lockdown alerts and push outbox.
   - [x] test device delete keeps user, admin soft delete/restore, last-super-admin guard.
   - [x] run full pytest suite.

---

## 10. Research References

- OWASP MASVS-AUTH: https://mas.owasp.org/MASVS-AUTH
- OWASP step-up weakness MASWE-0023: https://mas.owasp.org/MASWE-0023
- OWASP strong biometrics: https://mas.owasp.org/MASTG/best-practices/MASTG-BEST-0031
- OWASP biometric cryptographic binding: https://mas.owasp.org/MASTG/best-practices/MASTG-BEST-0036
- Android biometric login: https://developer.android.com/identity/sign-in/biometric-auth
- Android full-screen intent limits: https://source.android.com/docs/core/permissions/fsi-limits
- NIST SP 800-63B-4 AAL: https://pages.nist.gov/800-63-4/sp800-63b/aal
- NCSC privileged access management: https://www.ncsc.gov.uk/collection/secure-system-administration/use-privileged-access-management

---

## 11. Build Change Log

Every code change updates this section and the relevant checklist above.

- 2027-01-02: Created `docs/ADMIN_CONTROL_APP_PLAN.md` with accepted defaults, deep security/feature architecture, backend/app design, phased checklist, and Phase 1 detailed task list.
- 2027-01-02: Baseline backend tests run from repo root: **65 passed**.
- 2027-01-02: Added Phase 1 models in `backend/app/models/entities.py`: `User.auth_epoch`, `must_change_password`, `last_login_at`, `deleted_by_user_id`, `purge_after`; new `AdminDevice`, `AuthSession`, `AdminMfaCredential`, `AdminRecoveryCode`, `StepUpChallenge`, `AdminPushOutbox`, `AuthThrottle` tables (schema/migration pending).
- 2027-01-02: Added admin session, MFA-token, step-up, device-enrollment, lockout, and push-engine settings to `backend/app/core/config.py`.
- 2027-01-02: Added `backend/app/core/permissions.py` with the role/permission catalog and super_admin inheritance rules.
- 2027-01-02: Reworked `backend/app/core/security.py`: auth-epoch token validation, revocable admin-session context validation, admin access/refresh/MFA token helpers, `get_admin_context`, role inheritance, and `require_permission`.
- 2027-01-02: Added `backend/app/services/admin_auth.py`: DB-backed auth throttle, TOTP + hashed recovery codes, session creation/rotation with reuse detection, device enrollment signature verification, active-device revocation, and body-bound ECDSA step-up challenge verification (428 contract).
- 2027-01-02: Added request schemas in `backend/app/schemas/admin_auth.py` for login, MFA setup/verify, refresh, device enrollment, push token, and step-up challenge.
- 2027-01-02: Added `backend/app/api/v1/admin_auth.py` (password + TOTP login, setup/verify, refresh/logout/sessions, device enroll/list/revoke, push-token registration, step-up challenge) and mounted it at `/api/v1/admin/auth` in `backend/app/main.py`.
- 2027-01-02: Added `backend/app/services/admin_push.py`: privacy-safe admin FCM payloads, outbox drain with device/category/origin filtering, invalid-token cleanup, retry/backoff, and background `AdminPushEngine`.
- 2027-01-02: Extended `backend/app/services/admin_alerts.py` so `record_admin_alert` writes one outbox row per active elevated admin in the same transaction (with optional excluded admins and critical severity), and started/stopped the push engine in `backend/app/main.py` lifespan.
- 2027-01-02: Updated `backend/app/api/v1/auth.py`: auth epoch claims in access/refresh tokens, epoch checks on refresh, last-login tracking, and a transactional "new user registered" admin alert/outbox event.
- 2027-01-02: Updated `DELETE /api/v1/users/me` in `backend/app/api/v1/users.py` to bump the auth epoch (invalidating existing tokens) and raise an account-deleted admin alert/outbox event.
- 2027-01-02: Updated Guard heartbeat/presence in `backend/app/api/v1/guard.py` to emit transactional critical "lockdown confirmed" and warning "lockdown ended" admin alerts on real state transitions.
- 2027-01-02: Seeded the bootstrap admin in `backend/app/services/seed.py` as `super_admin` so the first admin owns governance permissions.
- 2027-01-02: Added migration `033_admin_control_foundation` for users auth-epoch/lifecycle columns, admin devices/sessions/MFA/recovery/step-up/outbox/throttle tables, and super-admin promotion; verified upgrade → downgrade → upgrade on a temporary SQLite database.
- 2027-01-02: Added `get_elevated_auth_context()` to `backend/app/core/security.py`, accepting both legacy elevated tokens and revocable admin-app sessions for endpoints that conditionally require step-up.
- 2027-01-02: Extended `RoleUpdateRequest` in `backend/app/schemas/dto.py` to accept `operator` and `super_admin` roles.
- 2027-01-02: Updated `backend/app/api/v1/admin.py`: super-admin-only admin role changes, last-active-admin/super-admin protection, session/epoch invalidation on block/disable/role changes, soft-delete + restore + super-admin-only purge endpoints (30-day window), purge of new admin auth tables, safe guard-device deletion that retains the owner, `include_deleted` user listing, and conditional biometric step-up on `POST /admin/guard/commands` for revocable sessions.
- 2027-01-02: Updated explicit role checks in `backend/app/api/v1/incidents.py`, `backend/app/api/v1/ai.py`, and `backend/app/services/autopilot.py` to honor `super_admin` inheritance.
- 2027-01-02: Refined `admin.user_role_updated` behavior so promotions keep existing sessions valid (authorization loads live DB roles) while demotions/disablement bump `auth_epoch` and revoke sessions.
- 2027-01-02: Fixed admin access tokens to embed `sid` and `dev` claims by updating `create_admin_access_token` and `admin_auth._issue_session_tokens`; added Phase 1 tests for MFA/login/refresh reuse/enrollment/step-up/logout, push outbox filtering, and event alerts, plus updated existing tests for `super_admin`, owner-preserving guard-device delete, and soft-delete/restore/purge.
- 2027-01-02: Updated web dashboard role compatibility: `dashboard/src/lib/navigation.ts` adds `super_admin` full-admin inheritance and `canAccessDashboard` for operator/reviewer/admin roles; `dashboard/src/app/page.tsx` accepts all dashboard roles and loads admin data for `super_admin`; `dashboard/src/lib/api.ts` expands `AdminRole` and user lifecycle fields; `dashboard/src/components/admin/UsersWorkspace.tsx` adds full role options, protected admin-account actions, a Recently deleted view with restore and super-admin-only purge, and accurate soft-delete copy. `npx tsc --noEmit` passed.
- 2027-01-02: Hardened `backend/app/api/v1/admin.py` account governance: added `_ensure_can_manage_admin_account` so only `super_admin` can block, unblock, delete, or restore a full-admin account, and rejected self role/active-status changes in `PATCH /admin/users/{id}/role`.
- 2027-01-02: Added the missing "lockdown queued" admin alert/outbox event in `POST /admin/guard/commands` when an `engage_lockdown` command is queued, with device/command/actor/expiry details.
- 2027-01-02: Added `test_admin_account_governance_protects_admins_and_self` (passes standalone) covering super-admin-only admin block/delete/restore/role changes and self role/active-status protection, and updated `test_admin_alerts_record_sms_failures` for the new lockdown-queued alert and unread counts.
- 2027-01-02: Verification: full backend suite `python -m pytest backend/app/tests/test_guardian_backend.py -q` → **70 passed** (only sklearn pickle version warnings); dashboard `npm run build` → compiled, lint/typecheck passed, 5 static pages generated. Phase 1 core foundation complete; `guard_commands` push-tracking fields deferred.
- 2027-01-02: Scaffolded the `:admin-app` Android module (`com.aistudio.guardianai.admin`, minSdk 24, compile/target 36, version `0.1.0`): added module Gradle config with debug/release `BACKEND_BASE_URL` and stable-HTTPS release validation, debug/release network security configs, manifest/permissions/backup exclusion, FirebaseMessaging service, notification channel metadata, vector icons, and copied the Guardian palette/fonts (Outfit/Nunito) with Material 3 light theme. Root `settings.gradle.kts` includes `:admin-app`; `gradle/libs.versions.toml` adds `androidx.biometric`, `androidx.fragment-ktx`, and `zxing-core`.
- 2027-01-02: Implemented the Phase 2 admin security shell: Moshi DTO/Retrofit API client, encrypted DataStore session store (AES-GCM Keystore key with device-ID persistence and stable session ciphertext on transient locked-device key failures), StrongBox-preferred/TEE-fallback EC P-256 signing key with per-use strong biometric auth and biometric-enrollment invalidation, `BiometricPrompt` helper, repository flow for password → TOTP setup/verify → session rotation/refresh → device enrollment → `/me` sync → alerts read actions → push token registration, and local challenge unlock followed by server session validation. Added key-missing detection that revokes the stale server device record and returns the admin to login for re-enrollment after biometric-key invalidation.
- 2027-01-02: Implemented the admin Compose UI shell: loading/login/MFA setup (ZXing QR)/TOTP/recovery-code/enrollment/lock screens, floating Home/Alerts/Settings dock, Home security status, alerts inbox with unread/read-all actions, Settings account/security/notification/session controls, `FLAG_SECURE`, 2-minute background auto-lock, notification deep-link handling, and privacy-safe FCM notification channels (`admin_emergency`, `admin_device`, `admin_users`, `admin_general`) with critical ongoing notifications and local self-test. Removed password from saved instance state and avoided comments in added source.
- 2027-01-02: Added `AdminDtoJsonTest` covering login/MFA setup, session payload → admin session conversion, `/me` device flags, enrollment canonical response, alerts, API error detail parsing, and `AdminSession` round-trip/defaults. Fixed `@Json` use-site targets to `@param:Json` for Kotlin 2.2/Moshi KSP. Verification: `.\gradlew.bat :admin-app:testDebugUnitTest :admin-app:assembleDebug --console=plain` → **BUILD SUCCESSFUL** (49 tasks, unit tests pass); `.\gradlew.bat :app:compileDebugKotlin --console=plain` → **BUILD SUCCESSFUL** (existing app compiles; pre-existing Moshi/deprecation warnings only). Phase 2 code complete; live FCM remains blocked by missing `google-services.json` and unlock/server test-push backend endpoints are deferred.
- 2027-01-02: Implemented Phase 3 backend operations support in `backend/app/api/v1/admin.py`: user detail/stats, sessions list/revoke/revoke-all, login history, richer user listing/guard devices/usage, and super-admin/full-admin governance protections (self-role/self-account restrictions, super-admin-only full-admin management, last-active-admin protection, session/epoch revocation on demotion/disable). Added `GET /api/v1/admin/users/{id}`, `/sessions`, `DELETE /sessions/{sid}`, `/sessions/revoke-all`, and `/login-history`; deleted users remain inspectable for detail/sessions/history while `/usage` is unavailable.
- 2027-01-02: Implemented Phase 3 backend Guard/incident operations in `backend/app/api/v1/admin.py`: richer fleet detail/telemetry/readiness/location/emergency-contact data, live-map payload with devices/emergencies/shutdown alerts, command listing/cancellation (`pending`/`delivered` only, audited as `admin.guard_command_cancelled`), `confirmation_phrase` on `AdminGuardCommandCreate` enforced for revocable sessions on `end_lockdown`/`stop_siren` before step-up, and incident review transitions for reviewer/admin roles. Cancellation is admin-only.
- 2027-01-02: Expanded `backend/app/tests/test_guardian_backend.py` for user detail/stats/sessions/revoke-all/login-history, typed confirmation approval/rejection, command cancellation restrictions, incident review authorization/transitions, deleted-user endpoint behavior, and live-map payloads. Targeted rerun passed (`.. [100%]`); full suite passed: **71 passed** with only sklearn pickle-version warnings.
- 2027-01-02: Implemented Phase 3 Android data layer in `:admin-app`: added Moshi DTOs for dashboard/system health/activity, step-up challenges, user detail/stats/sessions/login history, guard fleet/readiness/telemetry/commands/events/live map, incidents/detail/review/events, and user mutations; added Retrofit endpoints and `AdminOperationsRepository` with one-time Guard command body serialization and exact-byte retry for step-up.
- 2027-01-02: Implemented Phase 3 Android ViewModel flows in `AdminAppViewModel.kt`/`OperationsUiState.kt`: operations loading/error state, user governance actions, session revoke/revoke-all, Guard command submit with reason/typed phrase and `BIOMETRIC_STRONG` step-up retry, command cancellation, incident filtering/detail/review, and `step_up_replayed`/biometric failure error handling.
- 2027-01-02: Implemented Android Guard operations UI (`GuardScreens.kt`) and shared operations components (`OperationsComponents.kt`): fleet search/filter/cards, Guard device detail with telemetry/readiness/location/contact/commands/events, command dialog with per-command typed confirmation, conditional location-ping consent, command receipt/cancel controls, and Lockdown Command Center for active lockdowns/armed devices with full-admin-only commands. Added shared helpers in `AdminComponents.kt`: `typedConfirmationPhrase`, `isFullAdminRole`, `isSuperAdminRole`, `commandLabel`, `incidentStatusLabel`, `humanLabel`.
- 2027-01-02: Implemented Android Users and Incidents UI: users list (`UsersScreens.kt`) with search/role filters/include-deleted, user detail/profile/stats/guard devices/sessions/login history/usage, role and account lifecycle dialogs (reasoned block, unblock, soft delete, restore, super-admin-only purge with exact `PURGE <email>` client validation), current-session revoke protection, and purge-state requested guard. Incidents (`IncidentScreens.kt`) adds status/search filtering, incident detail, missing fields, AI summary, review transition selection/notes, timeline, and review-message display.
- 2027-01-02: Implemented Android Live Map (`LiveMapScreen.kt`, osmdroid `6.1.20` added to `gradle/libs.versions.toml` and `admin-app/build.gradle.kts`): MAPNIK tiles, Dhaka initial center, lifecycle-managed MapView in `AndroidView`, OSM cache under `cacheDir/osmdroid`, device/emergency/shutdown markers with stable selection prefixes and colors, clickable info panels linking to device/incident detail, and legend/loading/error states.
- 2027-01-02: Integrated Phase 3 Android navigation/Home/More in `UnlockedScreens.kt`/`MoreScreen.kt`: routes and role-restricted fallback for incidents, incident detail, guard fleet/device, lockdown center, live map, users/user detail, and More; dock changed to Home/Incidents/Guard/More with unread alert badge; Home header alert bell, refreshable command center metrics, quick actions, and recent activity; More workspace shortcuts (Alerts, Live Map, Lockdown Center, Users for full admin, Settings), profile, operational snapshot, role-limit note, quick lock, and version display.
- 2027-01-02: Added Phase 3 DTO tests in `AdminDtoJsonTest.kt` (`parsesStepUpDashboardAndGuardCommandPayloads`, `parsesUserDetailSessionsIncidentAndLiveMapPayloads`). Fixed LiveMapScreen lifecycle-owner import to `androidx.lifecycle.compose.LocalLifecycleOwner`. Verification: `.\gradlew.bat :admin-app:testDebugUnitTest :admin-app:assembleDebug --console=plain` → **BUILD SUCCESSFUL** (49 tasks, unit tests pass, APK assembled; non-fatal deprecation/missing-google-services warnings only); full backend suite → **71 passed**. Phase 3 core MVP complete; deferred items and runtime/FCM validation noted under Phase 3.
- 2027-01-02: Fixed local physical-device connectivity for the debug admin APK: debug `network_security_config.xml` now permits cleartext traffic for local development, `local.properties` points `guardian.backend.url.debug` at `http://192.168.0.101:8000` (PC Wi-Fi LAN IP), local SQLite DB backed up and migrated to `033_admin_control_foundation`, and local uvicorn restarted on `0.0.0.0:8000` with current backend code. Verified LAN `GET /health` 200, OpenAPI contains `/api/v1/admin/auth/login` and `/api/v1/admin/guard/live-map`, and default admin login returns the expected MFA setup response. Rebuilt `admin-app-debug.apk` (22,555,520 bytes).
- 2027-01-02: Deployed Admin Control backend to Render production (`https://guardian-api-edy8.onrender.com`) from commit `377ec49` via the Render deploy hook. Production Neon migrated to `033_admin_control_foundation`; verified `/health` 200, new admin-auth/live-map OpenAPI routes present, `/api/v1/admin/auth/login` returns the expected 200 MFA-setup response, existing admin promoted to active `super_admin`, and production admin password reset to a generated credential stored only in gitignored `admin-credentials.local`. Fixed Admin Android cold-start tolerance by increasing `AdminApplication.kt` OkHttp timeouts to 30s connect / 90s read / 60s write. Built and verified signed release `admin-app-release.apk` (3,126,452 bytes, release BuildConfig points to `https://guardian-api-edy8.onrender.com`; signed with Guardian AI upload key). Added R8 keep coverage for the full `data` package so Moshi-generated `AdminSession` persistence survives release minification. Final production verification: `/health` 200, admin login returns `setup_required: true`, and `/api/v1/admin/auth/mfa/setup` returns QR/secret payload (production encryption key valid).
- 2027-01-02: Added optional temporary login prefill for demo/admin APK builds: `admin-app/build.gradle.kts` reads `guardian.temp.admin.email` / `guardian.temp.admin.password` (or env vars) into `BuildConfig.PREFILLED_ADMIN_EMAIL` / `PREFILLED_ADMIN_PASSWORD` with blank defaults in source; `LoginScreen` initializes the email/password fields from those values. Actual credentials remain only in gitignored `local.properties`/`admin-credentials.local` and are embedded only in the locally built APK, not committed. Bumped admin app to versionCode 2 / versionName 0.1.1 and rebuilt the signed release APK at `apk/GuardianAdmin-v0.1.1.apk` (3,126,456 bytes). Verified both prefill fields are non-empty in the generated release `BuildConfig` without printing secrets, and `aapt2 dump badging` confirms package `com.aistudio.guardianai.admin`, versionCode 2, versionName 0.1.1, label `Guardian Admin Control`, targetSdk 36. Verification: `.\gradlew.bat :admin-app:testDebugUnitTest :admin-app:assembleRelease --console=plain` → **BUILD SUCCESSFUL**. Login remains password → first-time TOTP QR/secret setup → recovery codes → strong biometric device enrollment; subsequent launches require biometric unlock.
- 2027-01-02: Enrolled production TOTP for `admin@guardianai.app` from the connected release device and stored the TOTP secret and single-use recovery codes only in gitignored `admin-credentials.local`. Fixed a biometric signing defect found during device enrollment: `BiometricPromptHelper.authenticate` never called `Signature.update(request.data)`, so enrollment/step-up signatures covered empty bytes and unlock self-verification failed. The helper now updates the signature with the canonical challenge bytes before prompting, and signs using the authenticated `result.cryptoObject.signature` (falling back to the original Signature). Bumped admin app to versionCode 3 / versionName 0.1.2. Verification: `.\gradlew.bat :admin-app:testDebugUnitTest :admin-app:assembleRelease --console=plain` → **BUILD SUCCESSFUL**; built `apk/GuardianAdmin-v0.1.2.apk` (3,126,456 bytes), installed over v0.1.1 with `adb install -r`, and completed production TOTP + StrongBox fingerprint device enrollment on the connected `24115RA8EG`; device is active (`57f70e2c-9…48ae5d`) and the app unlocked to the Command Center as `super_admin`.
