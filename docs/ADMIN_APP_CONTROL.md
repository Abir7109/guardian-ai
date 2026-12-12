# Admin App Control — Implementation Plan

Status: backend + dashboard deployed live (2026-12-11); Firebase configured; final APK built; GitHub release pending
Owner: Guardian AI
Goal: Let admins fully control the Android APK and its users from the dashboard:
block users, push admin messages, force APK updates, monitor app usage, and
issue remote commands (sync, lockdown, stop siren, unlock).

## Decisions

| Area | Decision |
| --- | --- |
| Push delivery | Firebase Cloud Messaging (FCM) as primary; polled inbox as fallback |
| Blocking | Access block only — cloud APIs stop, local Guard protection keeps running |
| Usage monitoring | Non-invasive activity analytics (no UsageStats / other-app inspection) |
| Remote controls | Sync now, remote config, engage lockdown, end lockdown/unlock, stop siren |
| APK hosting | GitHub Releases on the public `Abir7109/guardian-ai` repo |
| APK signing | Debug-signed (same keystore as installed builds → in-place updates) |
| New app version | `versionCode 3`, `versionName 1.2.0` |

## Prerequisites (owner actions)

1. Create a Firebase project, add Android app `com.aistudio.guardianai.bdrxmk`,
   download `google-services.json` to `app/google-services.json`.
2. Firebase → Project Settings → Service Accounts → generate a private key.
   Add these Render environment variables (never commit):
   - `FCM_PROJECT_ID`
   - `FCM_SERVICE_ACCOUNT_JSON` (raw JSON or base64)
3. Enable Firebase Cloud Messaging API in Google Cloud console.
4. Optional: keep Firebase config out of git; the app builds without it
   (google-services plugin uses `MissingGoogleServicesStrategy.WARN`) and falls
   back to polled delivery.

Without Firebase configured the APK still works; admin messages arrive on the
next telemetry sync instead of instantly. Adding Firebase later requires one
rebuild because FCM is compiled into the app.

## Architecture

- **FCM is a trigger, not the source of truth.** Data messages enqueue
  `GuardTelemetryWorker`, which fetches/executes/acks commands from the backend.
  Commands remain auditable server-side and expire safely.
- **Notification messages** are stored in the `notifications` table, delivered
  by FCM, shown on the device through a new `guard_admin` channel, and readable
  from an in-app inbox. If FCM is unavailable, the telemetry worker fetches
  unseen notifications and shows them.
- **Releases and remote config are DB-driven** and managed from a new dashboard
  "App Control" tab. The app checks version/config on launch, foreground, and
  heartbeat.
- **Blocking reuses `is_active`**, already enforced on every request
  (`backend/app/core/security.py`). Dedicated block/unblock endpoints add a
  reason and audit trail; the app maps the 403 to a clear message.
- **Activity analytics** is an append-only event table fed by a batched Android
  worker (app opens, sessions, screens, features). No message content or
  other-app usage is collected.

## Backend

### Migration `007_app_control`

New tables:

- `app_releases`: `id`, `platform`, `version_code`, `version_name`,
  `min_supported_version_code`, `apk_url`, `sha256`, `size_bytes`,
  `release_notes`, `is_active`, `published_by_user_id`, `published_at`,
  `created_at`.
- `app_config`: `key` (PK), `value_json`, `updated_by_user_id`, `updated_at`.
- `app_activity_events`: `id`, `user_id`, `device_fingerprint`, `event_type`,
  `screen`, `duration_seconds`, `metadata_json`, `client_event_id`,
  `occurred_at`, `created_at`; unique `(user_id, client_event_id)`.

New columns:

- `users`: `blocked_at`, `blocked_reason`, `blocked_by_user_id`.
- `guard_devices`: `fcm_token`, `push_token_updated_at`.
- `notifications`: `kind` (default `admin`), `data_json`, `sent_at`,
  `target_device_id` (nullable).

Indexes: activity by `(user_id, occurred_at)` and `(event_type, occurred_at)`;
releases by `(platform, version_code)`; devices by `fcm_token`.

### API endpoints

Auth / device:

- `POST /api/v1/guard/push-token` — register/refresh FCM token for the caller's
  device fingerprint.
- `DELETE /api/v1/guard/push-token` — clear token (logout / permission off).
- `GET /api/v1/notifications` — own inbox.
- `POST /api/v1/notifications/{id}/read` — mark read.
- `POST /api/v1/notifications/read-all`.

Public app control:

- `GET /api/v1/app/version?platform=android&version_code=N` — latest release,
  `update_available`, `force_update`, `min_supported_version_code`,
  `apk_url`, `sha256`, `release_notes`.
- `GET /api/v1/app/config` — public flags (safe subset only).

Activity:

- `POST /api/v1/app/activity` — batch ingest (≤100 events, deduped per user).

Admin:

- `POST /admin/users/{user_id}/block` — body `{reason}`; 400 for last active
  admin; 409 if already blocked.
- `POST /admin/users/{user_id}/unblock`.
- `POST /admin/notifications/send` — target `all | user | device`, title, body;
  stores notifications and pushes via FCM; returns recipient/push counts.
- `GET /admin/notifications?limit=` — recent admin sends.
- `GET /admin/app/releases` / `POST /admin/app/releases` (upsert by version) /
  `PATCH /admin/app/releases/{id}` (publish/unpublish).
- `GET /admin/app/config` / `PATCH /admin/app/config` (key/value upsert).
- `GET /admin/usage/overview?days=7|30` — DAU, sessions, avg duration, top
  screens/features, version distribution, active/new users.
- `GET /admin/users/{user_id}/usage?days=` — per-user activity summary.

Commands (extend `AdminGuardCommandCreate` literal):

- `request_checkin`, `request_location_ping` (existing)
- `sync_now` — enqueue incident/telemetry sync now.
- `engage_lockdown` — alarm + siren + lockdown state + telemetry; **no**
  emergency call/contact flows; admin-only.
- `end_lockdown` — admin unlock: clear alarm, stop siren/location sharing,
  reset lockdown; protection service keeps running; admin-only.
- `stop_siren` — stop siren only; admin-only.

On command creation, backend sends an FCM data message to the device token
(fire-and-forget) so the next worker run happens immediately. The existing
15-minute periodic worker remains the fallback.

### Auth behavior

- Login: if email/password valid but `is_active=false` → `403` detail
  `"Account blocked by administrator"`.
- Refresh: inactive user → `403` same detail; missing/deleted user → `401`.
- All authenticated endpoints already reject inactive users.

### FCM service (`backend/app/services/push.py`)

- Uses `google-auth` service-account credentials + FCM HTTP v1 (no heavy SDK).
- Sends to tokens in chunks; prunes tokens FCM reports as invalid.
- No-op with a logged warning when `FCM_PROJECT_ID` /
  `FCM_SERVICE_ACCOUNT_JSON` are not set.
- Add `google-auth>=2.35.0` to `backend/requirements.txt`.

### Purge helper

Extend `_purge_user_account_data` to delete `app_activity_events` for the user
(notifications/devices/commands already covered); clear FCM tokens with devices.

## Dashboard

- **Users & Roles**: Active/Blocked badge, Block/Unblock action with reason
  prompt, last-admin safeguard reflected from API errors.
- **Guard Devices**: command buttons for Sync now, Engage lockdown, End
  lockdown/unlock, Stop siren, routed through the existing reason/expiry
  confirmation composer. Shows push-ready status.
- **New "App Control" tab**:
  - Releases: publish new version (versionCode/name, min supported, APK URL,
    SHA-256, notes), activate/deactivate.
  - Push composer: audience selector (all/user/device), title/body, preview,
    recipient counts, recent sends.
  - Remote config: maintenance banner, admin messages enabled, photo capture
    default for new installs, command poll interval.
  - Usage: DAU/WAU, sessions, average duration, top screens/features, version
    distribution, active devices; per-user drilldown. Uses `recharts` (already
    installed).
- Types and calls in `dashboard/src/lib/api.ts`.

## Android

### Push

- Add `firebase-messaging` dependency; keep `google-services` plugin.
- `GuardianMessagingService` (FirebaseMessagingService):
  - token refresh → register via API; store token locally.
  - data messages → enqueue `GuardTelemetryWorker`; notification payloads are
    shown locally.
- `guard_admin` notification channel in `GuardNotificationHelper`.
- Register on login/startup when Firebase is configured; no crash when the
  Firebase config is missing.
- In-app inbox screen (list, mark read) reachable from Profile/Home.

### Blocking

- Parse login/refresh error detail; show "Account blocked by administrator" on
  the login screen.
- On 401 after failed refresh, clear tokens; set a "blocked" note when the API
  returns the blocked detail. Local Guard protection continues.
- Guard worker treats 401/403 as permanent stop (no retry storm).

### Force update

- `AppUpdateManager` checks `/app/version` on launch/foreground and stores the
  result; heartbeat response may also carry update info.
- Below `min_supported_version_code`: full-screen, non-dismissible update
  screen. Otherwise, dismissible update banner.
- Download with `DownloadManager`, verify SHA-256, open installer via
  `FileProvider` + `ACTION_VIEW`; requires `REQUEST_INSTALL_PACKAGES` and the
  user's "install unknown apps" permission.
- Debug-signed builds keep the signature stable for in-place updates.

### Remote commands

- Extend `GuardRemoteCommandPolicy` actions.
- `sync_now` → enqueue sync + ack.
- `engage_lockdown` → `GuardLockdownController.engageRemote()` (new function:
  no emergency call/SMS side effects).
- `end_lockdown` → `GuardLockdownController.release(context, "remote_admin")`.
- `stop_siren` → `GuardServiceController.stopSiren`.
- All acks keep the existing audit loop; admin commands are audited server-side.

### Remote config

- Cache `/app/config` in DataStore; apply on startup and heartbeat:
  `admin_messages_enabled`, `photo_capture_default`, `command_poll_minutes`,
  `maintenance_banner`.
- Never override user privacy choices silently.

### Activity analytics

- `AppActivityWorker` + bounded local queue (same pattern as telemetry).
- Events: `app_open`, `session_end` (duration), `screen_view`, `feature_used`
  (AI chat, report draft, checklist, case file, arm/disarm, test siren),
  login/logout. Batched every 15 min and on app background.
- No message content, no location beyond existing Guard telemetry.

### Version

- `versionCode 3`, `versionName 1.2.0`.
- Build with
  `GUARDIAN_BACKEND_URL_DEBUG=https://guardian-api-edy8.onrender.com`.

### Implemented in the local 1.2.0 build

- Push: `GuardPushService` + `GuardPushTokenRegistrar` (`firebase-messaging`
  added). Token registration retries on login/startup/heartbeat and is cleared
  on logout/block. Notification payloads show on the new `guard_admin` channel;
  data messages enqueue telemetry. The app still builds and polls when
  `google-services.json` is absent.
- Inbox fallback: the telemetry worker fetches unread notifications, displays
  them, and marks them read. A dedicated in-app inbox screen is not included;
  notifications surface through the system tray.
- Blocking: login parses the 403 detail (`Account blocked by administrator`);
  failed refresh signs out and posts a persistent blocked notice; heartbeat 403
  clears activity/push registration. Local Guard protection keeps running.
- Force update: `GuardUpdateManager` + `GuardUpdateDownloadWorker` download the
  APK with OkHttp, verify SHA-256, and open the installer via FileProvider.
  Forced updates show a non-dismissible screen with download progress polling;
  non-forced updates surface as a notification rather than a banner.
  `REQUEST_INSTALL_PACKAGES` and the `updates/` cache path are added.
- Remote commands: policy now allows `sync_now`, `engage_lockdown`,
  `end_lockdown`, and `stop_siren`; the worker executes and acks each. Remote
  lockdown reuses the existing `GuardLockdownController.engage(...)` path.
- Remote config: cached in SharedPreferences; `command_poll_minutes` drives the
  periodic worker, `maintenance_banner` shows as a one-time snackbar,
  `admin_messages_enabled` gates inbox polling, and the force-update message is
  applied. `photo_capture_default` is stored for future setup use only.
- Analytics: `GuardActivityReporter` queues bounded JSON events and flushes them
  in the telemetry worker. Implemented events: `app_open`, `session_end`,
  `screen_view`, `login`, `logout`. Queue is flushed/cleared on logout and
  account blocking to avoid cross-account attribution. Feature-level
  `feature_used` events are not instrumented yet.
- Verified locally: backend 35 tests, dashboard `tsc`/`next build`, Android
  50 unit tests, and `assembleDebug` for v3/1.2.0 with the branded splash and
  sheriff-ghost launcher icon (APK SHA-256
  `B256359E53A1EA3083598D3B3A18448FAC6F8D41EA5BC4D22887532A1A818113`).

## Testing

- Backend: block/unblock, force update/version, command permissions/ack,
  notification send with mocked FCM, activity ingest/usage aggregation, purge
  coverage. Full suite (30 existing + new) must pass.
- Dashboard: `npx tsc --noEmit` and `npm run build` must pass.
- Android: unit tests for command policy (including admin control commands);
  `gradlew testDebugUnitTest assembleDebug` must pass (currently 50 tests,
  0 failures, v3/1.2.0 APK built).
- Live E2E after deploy:
  1. Send push from dashboard → tray + inbox.
  2. Block user → app signs out, local Guard still runs; unblock → login works.
  3. Sync now / lockdown / stop siren / unlock → acked on dashboard.
  4. Usage tab shows activity; release publish forces v2 → v3 update.

## Deploy runbook

1. Backend changes + migration → push `render/main` → verify health and new
   endpoints.
2. Firebase env vars added in Render.
3. Dashboard build → push `render/main`.
4. Build debug APK with live URL; run unit tests.
5. Publish APK as GitHub release `v1.2.0`
   (`gh release create v1.2.0 ...`) and register it in App Control.
6. Install on the test device; set `min_supported_version_code = 3` once
   installed so older builds are forced to update.
7. Update `AI_AUTOPILOT_PLAN.md` changelog.

## Safety and operations

- Remote unlock intentionally bypasses the local-PIN rule per owner decision.
  Commands are admin-only, reason-gated, and audited. FCM credentials stay in
  Render env only.
- Blocking does not disable local protection; it only blocks cloud access.
- Debug signing is machine-specific: future updates must use the same
  `~/.android/debug.keystore` or installs will fail signature checks.
- FCM tokens are pruned on failure; invalid Firebase config degrades to
  polling, never a crash.
