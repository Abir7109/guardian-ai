from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

# Ensure backend package resolves cleanly
sys.path.insert(0, str(Path("backend").resolve()))
os.environ["DATABASE_URL"] = "sqlite:///./backend/test_guardian.db"
os.environ["GUARD_LOG_INGEST_KEY"] = "test-guard-log-key"
os.environ["DEVICE_LOG_INGEST_ENABLED"] = "true"
os.environ["DEVICE_LOG_DIR"] = "backend/test_device_logs"
os.environ["EMERGENCY_PROVIDER"] = "mock"

from app.ai.provider import LLMResult, redact_sensitive_fields  # noqa: E402
from app.api.v1.ai import _agent_output_is_safe  # noqa: E402
from app.core.database import Base, SessionLocal, engine  # noqa: E402
from app.core.rate_limit import ai_rate_limiter, auth_rate_limiter  # noqa: E402
from app.core.ttl_cache import sentinel_brief_cache  # noqa: E402
from app.main import app  # noqa: E402
from app.models.entities import GuardDevice  # noqa: E402
from app.rag.pipeline import HybridRAGPipeline  # noqa: E402
from app.services.seed import seed_initial_data  # noqa: E402


@pytest.fixture(scope="module", autouse=True)
def setup_test_db():
    db_path = Path("backend/test_guardian.db")
    if db_path.exists():
        db_path.unlink()
    log_dir = Path("backend/test_device_logs")
    if log_dir.exists():
        shutil.rmtree(log_dir)
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_initial_data(db)
        HybridRAGPipeline().ingest_default_if_empty(db)
    finally:
        db.close()
    yield
    # Dispose the SQLAlchemy pool before deleting the SQLite file so Windows
    # releases the file handle between module runs.
    engine.dispose()
    if db_path.exists():
        db_path.unlink()
    shutil.rmtree(log_dir, ignore_errors=True)


@pytest.fixture(autouse=True)
def reset_rate_limits():
    auth_rate_limiter.reset()
    ai_rate_limiter.reset()
    sentinel_brief_cache.clear()


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


def _auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_health_and_resources(client: TestClient):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    res = client.get("/api/v1/resources")
    assert res.status_code == 200
    items = res.json()
    assert any(x["contact_number"] == "999" and x["is_verified"] for x in items)


def test_full_13_step_workflow_and_security(client: TestClient):
    # 1. User registers
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "nusrat@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Nusrat Jahan",
            "phone": "+8801711000111",
            "preferred_language": "bn",
        },
    )
    assert reg.status_code == 201
    user_token = reg.json()["access_token"]

    # Register a second user to test ownership isolation
    reg2 = client.post(
        "/api/v1/auth/register",
        json={
            "email": "other@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Other User",
        },
    )
    assert reg2.status_code == 201
    other_token = reg2.json()["access_token"]

    # 2 & 3. User creates an incident (also simulating offline sync)
    inc_resp = client.post(
        "/api/v1/incidents",
        headers=_auth_header(user_token),
        json={
            "client_incident_id": "offline-inc-001",
            "category": "snatching",
            "status": "active",
            "title": "Phone snatched near Farmgate",
            "description": "My Samsung Galaxy A54 was snatched at Farmgate Bus Stand around 5:30 PM.",
            "device_brand": "Samsung",
            "device_model": "Galaxy A54",
            "imei": "356938035643809",
            "location": {
                "location_label": "Farmgate Bus Stand, Dhaka",
                "latitude": 23.7561,
                "longitude": 90.3872,
                "accuracy_meters": 18.5,
                "consent_granted": True,
            },
        },
    )
    assert inc_resp.status_code == 201
    inc_data = inc_resp.json()
    inc_id = inc_data["id"]
    # Verify IMEI is masked and never returned raw
    assert inc_data["imei_masked"] == "***********3809"
    assert "356938035643809" not in json.dumps(inc_data)

    # Verify other user cannot access Nusrat's incident
    forbidden = client.get(f"/api/v1/incidents/{inc_id}", headers=_auth_header(other_token))
    assert forbidden.status_code == 403

    # Verify invalid state transition is blocked
    bad_state = client.patch(
        f"/api/v1/incidents/{inc_id}",
        headers=_auth_header(user_token),
        json={"status": "approved"},
    )
    assert bad_state.status_code == 400

    # 4. Offline outbox sync idempotency test
    sync_payload = {
        "items": [
            {
                "client_event_id": "outbox-ev-001",
                "entity_type": "incident_event",
                "payload": {
                    "client_incident_id": "offline-inc-001",
                    "event_type": "observation",
                    "note": "Checked nearby police box at Farmgate",
                },
                "original_timestamp": "2026-11-16T11:45:00Z",
            }
        ]
    }
    s1 = client.post("/api/v1/sync/outbox", headers=_auth_header(user_token), json=sync_payload)
    assert s1.status_code == 200
    assert s1.json()["processed_ids"] == ["outbox-ev-001"]
    # Re-sending same client_event_id deduplicates safely
    s2 = client.post("/api/v1/sync/outbox", headers=_auth_header(user_token), json=sync_payload)
    assert s2.status_code == 200
    assert s2.json()["deduplicated_ids"] == ["outbox-ev-001"]
    # Deduplicated syncs still return the client -> server incident mapping.
    assert s2.json()["incident_id_map"] == {"offline-inc-001": inc_id}

    # Offline incident edits propagate on sync and return the server id mapping.
    sync_upsert = {
        "items": [
            {
                "client_event_id": "outbox-up-001",
                "entity_type": "incident_upsert",
                "payload": {
                    "client_incident_id": "offline-inc-001",
                    "title": "Phone snatched near Farmgate",
                    "description": "My Samsung Galaxy A54 with a Grameenphone SIM was snatched at Farmgate Bus Stand.",
                    "status": "active",
                    "device_brand": "Samsung",
                    "device_model": "Galaxy A54",
                },
                "original_timestamp": "2026-11-16T12:00:00Z",
            }
        ]
    }
    s3 = client.post("/api/v1/sync/outbox", headers=_auth_header(user_token), json=sync_upsert)
    assert s3.status_code == 200
    assert s3.json()["processed_ids"] == ["outbox-up-001"]
    assert s3.json()["incident_id_map"] == {"offline-inc-001": inc_id}
    fetched = client.get(f"/api/v1/incidents/{inc_id}", headers=_auth_header(user_token))
    assert fetched.status_code == 200
    assert "Grameenphone" in fetched.json()["description"]

    # 5. User completes protection checklist steps
    cl = client.get("/api/v1/protection/checklist", headers=_auth_header(user_token))
    assert cl.status_code == 200
    items = cl.json()
    assert len(items) >= 9
    first_item_id = items[0]["id"]
    upd_cl = client.patch(
        f"/api/v1/protection/checklist/{first_item_id}",
        headers=_auth_header(user_token),
        json={"is_completed": True, "notes": "Blocked GP SIM via 121"},
    )
    assert upd_cl.status_code == 200
    assert upd_cl.json()["is_completed"] is True

    # 6. AI summarises confirmed incident (deterministic fallback when keys unset)
    summ = client.post(
        f"/api/v1/ai/summarise?incident_id={inc_id}",
        headers=_auth_header(user_token),
    )
    assert summ.status_code == 200
    assert "Farmgate" in summ.json()["summary"]

    # 7. RAG retrieves relevant Bangladesh Online GD guidance in Bangla & English
    rag_en = client.post(
        "/api/v1/ai/retrieve",
        headers=_auth_header(user_token),
        json={"query": "How do I file an Online GD in Bangladesh?", "mode": "hybrid"},
    )
    assert rag_en.status_code == 200
    assert rag_en.json()["grounded"] is True
    assert any("gd.police.gov.bd" in c["source_url"] for c in rag_en.json()["citations"])

    rag_bn = client.post(
        "/api/v1/ai/chat",
        headers=_auth_header(user_token),
        json={"query": "আমার ফোন চুরি হয়েছে, সিম ব্লক ও জিডি করার নিয়ম কী?", "language": "bn"},
    )
    assert rag_bn.status_code == 200
    assert rag_bn.json()["grounded"] is True
    assert len(rag_bn.json()["citations"]) >= 1

    # Out-of-scope query returns insufficient evidence notice
    oos = client.post(
        "/api/v1/ai/chat",
        headers=_auth_header(user_token),
        json={"query": "How do I bake a chocolate croissant recipe?", "language": "en"},
    )
    assert oos.status_code == 200
    assert oos.json()["grounded"] is False

    # 8. Report draft generation & deterministic rule assessment
    draft = client.post(
        "/api/v1/ai/report-draft",
        headers=_auth_header(user_token),
        json={"incident_id": inc_id, "language": "en"},
    )
    assert draft.status_code == 200
    assert draft.json()["is_official_gd"] is False
    assert "DRAFT ONLY" in draft.json()["draft_text"]

    assess = client.get(f"/api/v1/ai/assess/{inc_id}", headers=_auth_header(user_token))
    assert assess.status_code == 200
    assert assess.json()["gd_readiness_score"] >= 70

    # Submit incident for review
    sub = client.patch(
        f"/api/v1/incidents/{inc_id}",
        headers=_auth_header(user_token),
        json={"status": "submitted_for_review"},
    )
    assert sub.status_code == 200

    # Regular user cannot access admin endpoints
    no_admin = client.get("/api/v1/admin/dashboard", headers=_auth_header(user_token))
    assert no_admin.status_code == 403

    # 9-12. Admin/Reviewer logs in, inspects, requests info, user updates, reviewer closes
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_token = admin_login.json()["access_token"]

    dash = client.get("/api/v1/admin/dashboard", headers=_auth_header(admin_token))
    assert dash.status_code == 200
    assert dash.json()["metrics"]["total_incidents"] >= 1

    rev_req = client.post(
        f"/api/v1/admin/incidents/{inc_id}/review",
        headers=_auth_header(admin_token),
        json={"decision": "additional_info_requested", "notes": "Please add SIM operator name."},
    )
    assert rev_req.status_code == 200
    assert rev_req.json()["status"] == "additional_info_requested"

    user_upd = client.patch(
        f"/api/v1/incidents/{inc_id}",
        headers=_auth_header(user_token),
        json={
            "status": "submitted_for_review",
            "description": "My Samsung Galaxy A54 with Grameenphone SIM was snatched at Farmgate Bus Stand at 5:30 PM.",
        },
    )
    assert user_upd.status_code == 200

    rev_close = client.post(
        f"/api/v1/admin/incidents/{inc_id}/review",
        headers=_auth_header(admin_token),
        json={"decision": "closed", "notes": "Internal guidance and draft review completed."},
    )
    assert rev_close.status_code == 200
    assert rev_close.json()["status"] == "closed"

    # 13. Audit logs recorded actions
    logs = client.get("/api/v1/admin/audit-logs", headers=_auth_header(admin_token))
    assert logs.status_code == 200
    actions = {entry["action"] for entry in logs.json()}
    assert "auth.register" in actions
    assert "incident.created" in actions
    assert "sync.outbox_batch" in actions
    assert "admin.incident_reviewed" in actions


def test_incident_agent_dossier_consent_and_guard_context(client: TestClient):
    owner_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "agent-owner@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Agent Owner",
            "preferred_language": "en",
        },
    )
    assert owner_reg.status_code == 201, owner_reg.text
    owner_token = owner_reg.json()["access_token"]

    other_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "agent-other@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Agent Other",
        },
    )
    assert other_reg.status_code == 201, other_reg.text
    other_token = other_reg.json()["access_token"]

    inc_resp = client.post(
        "/api/v1/incidents",
        headers=_auth_header(owner_token),
        json={
            "client_incident_id": "agent-incident-001",
            "category": "snatching",
            "status": "active",
            "title": "Phone snatched near Mirpur 10",
            "description": (
                "My Xiaomi Redmi Note 14 Pro+ was snatched near Mirpur 10 "
                "Roundabout while I was waiting for a rickshaw."
            ),
            "device_brand": "Xiaomi",
            "device_model": "Redmi Note 14 Pro+ 5G",
            "imei": "356938035643809",
            "location": {
                "location_label": "Mirpur 10 Roundabout, Dhaka",
                "latitude": 23.8069,
                "longitude": 90.3687,
                "accuracy_meters": 12.0,
                "consent_granted": True,
            },
        },
    )
    assert inc_resp.status_code == 201, inc_resp.text
    inc_id = inc_resp.json()["id"]

    fingerprint = "agent-guard-fingerprint-0001"
    heartbeat = client.post(
        "/api/v1/guard/devices/heartbeat",
        headers=_auth_header(owner_token),
        json={
            "device_fingerprint": fingerprint,
            "label": "Agent Guard phone",
            "armed": True,
            "lockdown_active": True,
            "sim_state": "changed",
            "battery_percent": 37,
            "location_sharing": True,
        },
    )
    assert heartbeat.status_code == 200, heartbeat.text
    device_id = heartbeat.json()["device_id"]

    dossier = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(owner_token),
        json={
            "incident_id": inc_id,
            "query": "What should I do first?",
            "language": "auto",
            "include_guard_context": True,
        },
    )
    assert dossier.status_code == 200, dossier.text
    body = dossier.json()
    assert body["incident_id"] == inc_id
    assert body["language"] == "en"
    assert body["summary"]
    assert body["timeline"]
    assert body["readiness"]["score"] >= 70
    assert body["next_actions"]
    assert body["missing_info"]
    assert body["draft"].startswith("[DRAFT ONLY")
    assert body["citations"]
    assert body["grounded"] is True
    assert body["requires_confirmation"] is True
    assert body["tool_trace"]
    assert body["guard_context"]["device_id"] == device_id
    assert "latitude" not in body["guard_context"]
    assert "longitude" not in body["guard_context"]
    assert "23.8069" not in dossier.text
    assert "90.3687" not in dossier.text
    assert "356938035643809" not in dossier.text

    no_guard = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(owner_token),
        json={"incident_id": inc_id, "include_guard_context": False},
    )
    assert no_guard.status_code == 200, no_guard.text
    assert no_guard.json()["guard_context"] is None

    location_off = client.post(
        "/api/v1/guard/devices/heartbeat",
        headers=_auth_header(owner_token),
        json={
            "device_fingerprint": fingerprint,
            "label": "Agent Guard phone",
            "armed": True,
            "lockdown_active": True,
            "sim_state": "changed",
            "battery_percent": 37,
            "location_sharing": False,
        },
    )
    assert location_off.status_code == 200, location_off.text
    privacy_body = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(owner_token),
        json={"incident_id": inc_id, "include_guard_context": True},
    )
    assert privacy_body.status_code == 200, privacy_body.text
    private_guard = privacy_body.json()["guard_context"]
    assert private_guard["location_sharing"] is False
    assert private_guard["location_age_seconds"] is None

    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_token = admin_login.json()["access_token"]
    admin_view = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(admin_token),
        json={"incident_id": inc_id},
    )
    assert admin_view.status_code == 200, admin_view.text
    assert admin_view.json()["requires_confirmation"] is True

    cross_user = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(other_token),
        json={"incident_id": inc_id},
    )
    assert cross_user.status_code == 403

    consent_off = client.patch(
        "/api/v1/users/me",
        headers=_auth_header(owner_token),
        json={"consent_ai_processing": False},
    )
    assert consent_off.status_code == 200
    denied = client.post(
        "/api/v1/ai/incident-agent",
        headers=_auth_header(owner_token),
        json={"incident_id": inc_id},
    )
    assert denied.status_code == 403

    logs = client.get("/api/v1/admin/audit-logs", headers=_auth_header(admin_token))
    assert logs.status_code == 200
    assert "ai.incident_agent" in {entry["action"] for entry in logs.json()}


def test_incident_agent_output_guard():
    assert _agent_output_is_safe("Verify the draft and call 999 if there is immediate danger.")
    assert _agent_output_is_safe(
        "This is not an official police report; verify every field before filing."
    )
    assert not _agent_output_is_safe("The phone was seen at 23.8069, 90.3687.")
    assert not _agent_output_is_safe("IMEI 356938035643809 is confirmed.")
    assert not _agent_output_is_safe("Call the suspect at 01712345678.")
    assert not _agent_output_is_safe("The GD has been filed successfully.")
    assert not _agent_output_is_safe("I have blocked the SIM.")
    assert not _agent_output_is_safe("This is an official police report.")


def test_claim_verifier_flags_invented_phone_and_url(client: TestClient):
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "trust-check@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Trust Check",
        },
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]

    text = (
        "Visit https://gd.police.gov.bd/ and call 999. "
        "For faster help call 01399999999 or visit https://gd-police-help.example."
    )
    resp = client.post(
        "/api/v1/ai/verify-claims",
        headers=_auth_header(token),
        json={"text": text},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert len(data["verified_claims"]) == 1
    assert len(data["unsupported_claims"]) == 1
    unsupported = data["unsupported_claims"][0]
    assert "01399999999" in unsupported["entities"]
    assert "https://gd-police-help.example" in unsupported["entities"]
    assert data["checked_entities"] == 4
    assert data["coverage"] == 0.5
    assert {citation["source_url"] for citation in data["citations_used"]} == {
        "https://gd.police.gov.bd/",
        "https://nhd.gov.bd/999",
    }

    lookalike = client.post(
        "/api/v1/ai/verify-claims",
        headers=_auth_header(token),
        json={"text": "Open https://gd.police.gov.bd.evil.example/ now."},
    )
    assert lookalike.status_code == 200
    lookalike_data = lookalike.json()
    assert lookalike_data["unsupported_claims"]
    assert lookalike_data["coverage"] == 0.0


def test_claim_verifier_handles_text_without_contact_entities(client: TestClient):
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "trust-empty@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Trust Empty",
        },
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]

    resp = client.post(
        "/api/v1/ai/verify-claims",
        headers=_auth_header(token),
        json={"text": "Verify the draft before filing."},
    )
    assert resp.status_code == 200
    data = resp.json()
    assert data["verified_claims"] == []
    assert data["unsupported_claims"] == []
    assert data["checked_entities"] == 0
    assert data["coverage"] == 1.0


def test_llm_redaction_masks_imei_phone_and_coordinates():
    text = (
        "IMEI 356938035643809, phone 01712345678 / +8801812345678, "
        "location 23.806912, 90.368712."
    )
    redacted = redact_sensitive_fields(text)
    assert "356938035643809" not in redacted
    assert "01712345678" not in redacted
    assert "+8801812345678" not in redacted
    assert "23.806" in redacted
    assert "23.806912" not in redacted
    assert "90.368712" not in redacted


def test_ml_inference_and_nlp_extract(client: TestClient):
    reg = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert reg.status_code == 200, reg.text
    token = reg.json()["access_token"]

    ext = client.post(
        "/api/v1/ai/extract",
        headers=_auth_header(token),
        json={"narrative": "গতকাল মিরপুর ১০ এলাকায় আমার Samsung ফোন চুরি হয়েছে।"},
    )
    assert ext.status_code == 200
    assert ext.json()["device_brand"] == "Samsung"
    assert ext.json()["intent"] == "report_theft"

    # Test real ML model loading & inference if training completed
    model_meta = Path("ml/models/model_metadata.json")
    if model_meta.exists():
        bad_vec = client.post(
            "/api/v1/ai/ml/predict-context",
            headers=_auth_header(token),
            json={"features": [0.1, 0.2]},
        )
        assert bad_vec.status_code == 422

        valid_vec = client.post(
            "/api/v1/ai/ml/predict-context",
            headers=_auth_header(token),
            json={"features": [0.0] * 561},
        )
        assert valid_vec.status_code == 200
        data = valid_vec.json()
        assert "predicted_activity" in data
        assert "xai_top_signals" in data


def test_guard_live_map_location_and_case_file_flow(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_token = admin_login.json()["access_token"]

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "guard-owner@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Guard Owner",
        },
    )
    assert reg.status_code == 201
    user_token = reg.json()["access_token"]

    inc_resp = client.post(
        "/api/v1/incidents",
        headers=_auth_header(user_token),
        json={
            "client_incident_id": "guard-offline-001",
            "category": "suspected_theft",
            "status": "active",
            "title": "Guard emergency incident",
            "description": "My phone was taken while walking near Dhanmondi Lake at 9 PM.",
            "location": {
                "location_label": "Dhanmondi Lake, Dhaka",
                "latitude": 23.7465,
                "longitude": 90.3760,
                "accuracy_meters": 12.0,
                "consent_granted": True,
            },
        },
    )
    assert inc_resp.status_code == 201, inc_resp.text
    inc_id = inc_resp.json()["id"]

    transition = client.patch(
        f"/api/v1/incidents/{inc_id}",
        headers=_auth_header(user_token),
        json={"status": "submitted_for_review"},
    )
    assert transition.status_code == 200, transition.text
    assert transition.json()["status"] == "submitted_for_review"

    fingerprint = "guard-device-fingerprint-0001"
    heartbeat = client.post(
        "/api/v1/guard/devices/heartbeat",
        headers=_auth_header(user_token),
        json={
            "device_fingerprint": fingerprint,
            "label": "Guard test phone",
            "manufacturer": "Google",
            "brand": "Google",
            "model": "Pixel 7",
            "armed": True,
            "protection_service_running": True,
            "location_sharing": False,
        },
    )
    assert heartbeat.status_code == 200, heartbeat.text
    device_id = heartbeat.json()["device_id"]

    ping = client.post(
        "/api/v1/guard/location",
        headers=_auth_header(user_token),
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.7501,
            "longitude": 90.3802,
            "accuracy_meters": 8.5,
            "source": "routine",
        },
    )
    assert ping.status_code == 200, ping.text
    assert ping.json()["status"] == "accepted"

    devices = client.get("/api/v1/admin/guard/devices", headers=_auth_header(admin_token))
    assert devices.status_code == 200
    device = next(item for item in devices.json() if item["id"] == device_id)
    assert device["last_latitude"] == pytest.approx(23.7501)
    assert device["last_longitude"] == pytest.approx(90.3802)
    assert device["last_location_source"] == "routine"
    assert device["location_sharing"] is True
    assert device["location_age_seconds"] is not None

    live = client.get("/api/v1/admin/guard/live-map", headers=_auth_header(admin_token))
    assert live.status_code == 200
    live_device = next(item for item in live.json()["devices"] if item["id"] == device_id)
    assert live_device["latitude"] == pytest.approx(23.7501)
    assert live_device["armed"] is True

    event_batch = client.post(
        "/api/v1/guard/events",
        headers=_auth_header(user_token),
        json={
            "device_fingerprint": fingerprint,
            "events": [
                {
                    "client_event_id": "guard-event-0001",
                    "event_type": "incident_created",
                    "severity": "warning",
                    "source": "guard_trigger",
                    "note": "Guard alarm triggered; incident synced",
                    "incident_id": inc_id,
                    "latitude": 23.7512,
                    "longitude": 90.3813,
                }
            ],
        },
    )
    assert event_batch.status_code == 202, event_batch.text
    assert event_batch.json()["accepted_ids"] == ["guard-event-0001"]

    live_after_event = client.get(
        "/api/v1/admin/guard/live-map", headers=_auth_header(admin_token)
    )
    assert live_after_event.status_code == 200
    emergency = next(
        item for item in live_after_event.json()["emergencies"] if item["incident_id"] == inc_id
    )
    assert emergency["latitude"] == pytest.approx(23.7512)
    assert emergency["case_file_status"] == "pending"

    sync = client.post(
        "/api/v1/sync/outbox",
        headers=_auth_header(user_token),
        json={
            "items": [
                {
                    "client_event_id": "guard-casefile-0001",
                    "entity_type": "incident_case_file",
                    "payload": {
                        "client_incident_id": "guard-offline-001",
                        "trigger_source": "guard_emergency",
                        "generated_at": "2026-11-27T10:00:00Z",
                        "draft_text": (
                            "[DRAFT ONLY — NOT AN OFFICIALLY SUBMITTED GENERAL DIARY]\n\n"
                            "Subject: On-device guard case file\n"
                            "Narrative: Phone taken near Dhanmondi Lake."
                        ),
                        "missing_information": ["device_invoice"],
                        "timeline_count": 1,
                    },
                    "original_timestamp": "2026-11-27T10:00:00Z",
                }
            ]
        },
    )
    assert sync.status_code == 200, sync.text
    assert sync.json()["processed_ids"] == ["guard-casefile-0001"]

    case_files = client.get("/api/v1/admin/case-files", headers=_auth_header(admin_token))
    assert case_files.status_code == 200
    case_file = next(item for item in case_files.json() if item["incident_id"] == inc_id)
    assert case_file["source"] == "backend_ai"
    assert case_file["case_file_status"] == "ai_enhanced"
    assert case_file["is_official_gd"] is False

    detail = client.get(
        f"/api/v1/admin/incidents/{inc_id}/case-file",
        headers=_auth_header(admin_token),
    )
    assert detail.status_code == 200
    detail_body = detail.json()
    assert "DRAFT ONLY" in detail_body["draft_text"]
    assert detail_body["is_official_gd"] is False
    assert detail_body["coordinates"]["latitude"] == pytest.approx(23.7465)
    assert detail_body["coordinates"]["longitude"] == pytest.approx(90.3760)
    assert any(
        event["event_type"] == "case_file_generated" for event in detail_body["timeline"]
    )

    owner_view = client.get(f"/api/v1/incidents/{inc_id}", headers=_auth_header(user_token))
    assert owner_view.status_code == 200
    assert "23.7465" not in owner_view.text

    incident_row = next(
        item
        for item in client.get(
            "/api/v1/admin/incidents", headers=_auth_header(admin_token)
        ).json()
        if item["id"] == inc_id
    )
    assert "device_name" in incident_row
    assert incident_row["has_case_file"] is True
    assert incident_row["case_file_status"] in {"ai_enhanced", "on_device_draft"}
    assert case_file["device_name"] is None or isinstance(case_file["device_name"], str)

    plan = client.post(
        "/api/v1/ai/action-plan",
        headers=_auth_header(user_token),
        json={"incident_id": inc_id, "language": "en"},
    )
    assert plan.status_code == 200, plan.text
    plan_body = plan.json()
    assert plan_body["steps"]
    assert any(step["key"] == "gd" for step in plan_body["steps"])
    assert plan_body["disclaimer"]
    assert plan_body["language"] == "en"

    brief = client.get(
        "/api/v1/admin/ai/emergency-brief",
        headers=_auth_header(admin_token),
        params={"incident_id": inc_id, "window_minutes": 30},
    )
    assert brief.status_code == 200, brief.text
    brief_body = brief.json()
    assert brief_body["incident_id"] == inc_id
    assert brief_body["severity"] in {"high", "critical"}
    assert brief_body["confidence"] in {"medium", "high"}
    assert brief_body["summary"]
    assert brief_body["bullets"]
    assert any(action["key"] == "call_owner" for action in brief_body["recommended_actions"])
    assert all(
        action["requires_confirmation"] for action in brief_body["recommended_actions"]
    )
    assert brief_body["data_freshness"]["events_age_seconds"] is not None
    assert brief_body["sources"]
    assert brief_body["grounded"] is True
    assert brief_body["disclaimer"]
    for raw_coordinate in ("23.7465", "90.3760", "23.7501", "90.3802", "23.7512", "90.3813"):
        assert raw_coordinate not in brief.text

    by_device = client.get(
        "/api/v1/admin/ai/emergency-brief",
        headers=_auth_header(admin_token),
        params={"device_id": device_id},
    )
    assert by_device.status_code == 200, by_device.text
    assert by_device.json()["incident_id"] == inc_id

    missing = client.get(
        "/api/v1/admin/ai/emergency-brief",
        headers=_auth_header(admin_token),
        params={"incident_id": "missing-incident"},
    )
    assert missing.status_code == 404

    cached = client.get(
        "/api/v1/admin/ai/emergency-brief",
        headers=_auth_header(admin_token),
        params={"incident_id": inc_id, "window_minutes": 30},
    )
    assert cached.status_code == 200, cached.text
    assert cached.json()["summary_cached"] is True

    db = SessionLocal()
    try:
        device_row = db.get(GuardDevice, device_id)
        assert device_row is not None
        stale_at = datetime.now(timezone.utc) - timedelta(hours=2)
        device_row.last_seen_at = stale_at
        device_row.last_location_at = stale_at
        device_row.location_sharing = True
        device_row.sim_state = "changed"
        device_row.battery_percent = 4
        db.commit()
    finally:
        db.close()

    stale_brief = client.get(
        "/api/v1/admin/ai/emergency-brief",
        headers=_auth_header(admin_token),
        params={"incident_id": inc_id, "window_minutes": 30},
    )
    assert stale_brief.status_code == 200, stale_brief.text
    stale_body = stale_brief.json()
    assert stale_body["summary_cached"] is False
    assert stale_body["severity"] == "critical"
    assert stale_body["data_freshness"]["device_seen_age_seconds"] >= 7000
    assert stale_body["data_freshness"]["location_age_seconds"] >= 7000
    assert any(
        action["key"] == "secure_sim" for action in stale_body["recommended_actions"]
    )
    assert any(
        action["key"] == "treat_location_as_stale"
        for action in stale_body["recommended_actions"]
    )
    for raw_coordinate in ("23.7465", "90.3760", "23.7501", "90.3802", "23.7512", "90.3813"):
        assert raw_coordinate not in stale_brief.text


def test_guard_command_center_permissions_and_cancel(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    admin_token = admin_login.json()["access_token"]

    reviewer_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "guard-reviewer@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Guard Reviewer",
        },
    )
    assert reviewer_reg.status_code == 201
    reviewer_id = reviewer_reg.json()["user_id"]
    reviewer_token = reviewer_reg.json()["access_token"]

    role_update = client.patch(
        f"/api/v1/admin/users/{reviewer_id}/role",
        headers=_auth_header(admin_token),
        json={"role": "reviewer"},
    )
    assert role_update.status_code == 200

    fingerprint = "guard-device-fingerprint-0001"
    devices = client.get("/api/v1/admin/guard/devices", headers=_auth_header(admin_token))
    device_id = next(
        item["id"] for item in devices.json() if item["label"] == "Guard test phone"
    )

    missing_reason = client.post(
        "/api/v1/admin/guard/commands",
        headers=_auth_header(reviewer_token),
        json={"device_id": device_id, "command": "request_checkin"},
    )
    assert missing_reason.status_code == 422

    reviewer_ping = client.post(
        "/api/v1/admin/guard/commands",
        headers=_auth_header(reviewer_token),
        json={
            "device_id": device_id,
            "command": "request_location_ping",
            "reason": "Reviewer should not be able to force a location ping",
        },
    )
    assert reviewer_ping.status_code == 403

    reviewer_checkin = client.post(
        "/api/v1/admin/guard/commands",
        headers=_auth_header(reviewer_token),
        json={
            "device_id": device_id,
            "command": "request_checkin",
            "reason": "Confirm the owner is safe after the guard alarm",
        },
    )
    assert reviewer_checkin.status_code == 201, reviewer_checkin.text
    checkin_id = reviewer_checkin.json()["id"]

    admin_ping = client.post(
        "/api/v1/admin/guard/commands",
        headers=_auth_header(admin_token),
        json={
            "device_id": device_id,
            "command": "request_location_ping",
            "reason": "Active emergency requires a fresh location fix",
        },
    )
    assert admin_ping.status_code == 201, admin_ping.text

    pending = client.get(
        f"/api/v1/guard/commands/pending?device_fingerprint={fingerprint}",
        headers=_auth_header(
            client.post(
                "/api/v1/auth/login",
                json={"email": "guard-owner@example.com", "password": "StrongPassword!2026"},
            ).json()["access_token"]
        ),
    )
    assert pending.status_code == 200
    pending_ids = {item["id"] for item in pending.json()["commands"]}
    assert checkin_id in pending_ids

    history = client.get(
        f"/api/v1/admin/guard/commands?device_id={device_id}",
        headers=_auth_header(admin_token),
    )
    assert history.status_code == 200
    checkin_entry = next(item for item in history.json() if item["id"] == checkin_id)
    assert checkin_entry["reason"] == "Confirm the owner is safe after the guard alarm"
    assert checkin_entry["status"] == "pending"

    cancelled = client.post(
        f"/api/v1/admin/guard/commands/{checkin_id}/cancel",
        headers=_auth_header(reviewer_token),
    )
    assert cancelled.status_code == 200
    assert cancelled.json()["status"] == "cancelled"

    cancel_again = client.post(
        f"/api/v1/admin/guard/commands/{checkin_id}/cancel",
        headers=_auth_header(reviewer_token),
    )
    assert cancel_again.status_code == 409

    case_files = client.get("/api/v1/admin/case-files", headers=_auth_header(admin_token))
    incident_id = next(
        item["incident_id"]
        for item in case_files.json()
        if item["incident_id"] and item["incident_title"] == "Guard emergency incident"
    )
    reviewer_regenerate = client.post(
        f"/api/v1/admin/case-files/{incident_id}/regenerate",
        headers=_auth_header(reviewer_token),
    )
    assert reviewer_regenerate.status_code == 403

    admin_regenerate = client.post(
        f"/api/v1/admin/case-files/{incident_id}/regenerate",
        headers=_auth_header(admin_token),
    )
    assert admin_regenerate.status_code == 202
    assert admin_regenerate.json()["status"] == "queued"


def test_guard_location_registers_device_and_admin_can_delete(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_token = admin_login.json()["access_token"]

    register = client.post(
        "/api/v1/auth/register",
        json={
            "email": "guard-auto-register@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Guard Auto Register",
        },
    )
    assert register.status_code == 201
    user_token = register.json()["access_token"]

    fingerprint = "guard-location-first-device-0001"
    ping = client.post(
        "/api/v1/guard/location",
        headers=_auth_header(user_token),
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.7801,
            "longitude": 90.4102,
            "accuracy_meters": 7.5,
            "source": "routine",
        },
    )
    assert ping.status_code == 200, ping.text
    assert ping.json()["status"] == "accepted"
    device_id = ping.json()["device_id"]

    devices = client.get("/api/v1/admin/guard/devices", headers=_auth_header(admin_token))
    assert devices.status_code == 200
    device = next(item for item in devices.json() if item["id"] == device_id)
    assert device["armed"] is True
    assert device["protection_service_running"] is True
    assert device["location_sharing"] is True
    assert device["last_latitude"] == pytest.approx(23.7801)
    assert device["last_longitude"] == pytest.approx(90.4102)

    live = client.get("/api/v1/admin/guard/live-map", headers=_auth_header(admin_token))
    assert live.status_code == 200
    live_device = next(item for item in live.json()["devices"] if item["id"] == device_id)
    assert live_device["latitude"] == pytest.approx(23.7801)
    assert live_device["longitude"] == pytest.approx(90.4102)

    owner_delete = client.delete(
        f"/api/v1/admin/guard/devices/{device_id}",
        headers=_auth_header(user_token),
    )
    assert owner_delete.status_code == 403

    reviewer_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "guard-device-reviewer@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Guard Device Reviewer",
        },
    )
    assert reviewer_reg.status_code == 201
    reviewer_id = reviewer_reg.json()["user_id"]
    reviewer_token = reviewer_reg.json()["access_token"]
    role_update = client.patch(
        f"/api/v1/admin/users/{reviewer_id}/role",
        headers=_auth_header(admin_token),
        json={"role": "reviewer"},
    )
    assert role_update.status_code == 200

    reviewer_delete = client.delete(
        f"/api/v1/admin/guard/devices/{device_id}",
        headers=_auth_header(reviewer_token),
    )
    assert reviewer_delete.status_code == 403

    event_batch = client.post(
        "/api/v1/guard/events",
        headers=_auth_header(user_token),
        json={
            "device_fingerprint": fingerprint,
            "events": [
                {
                    "client_event_id": "guard-auto-register-event-0001",
                    "event_type": "guard_armed",
                    "severity": "info",
                    "source": "guard",
                    "note": "Device auto-registered from location telemetry",
                }
            ],
        },
    )
    assert event_batch.status_code == 202, event_batch.text

    deleted = client.delete(
        f"/api/v1/admin/guard/devices/{device_id}",
        headers=_auth_header(admin_token),
    )
    assert deleted.status_code == 200, deleted.text
    deleted_body = deleted.json()
    assert deleted_body["status"] == "deleted"
    assert deleted_body["device_id"] == device_id
    assert deleted_body["events_deleted"] == 1
    assert deleted_body["user_deleted"] is True
    assert deleted_body["user_email"] == "guard-auto-register@example.com"

    owner_relogin = client.post(
        "/api/v1/auth/login",
        json={"email": "guard-auto-register@example.com", "password": "StrongPassword!2026"},
    )
    assert owner_relogin.status_code == 401

    users_after = client.get("/api/v1/admin/users", headers=_auth_header(admin_token))
    assert users_after.status_code == 200
    assert all(
        item["email"] != "guard-auto-register@example.com" for item in users_after.json()
    )

    devices_after = client.get(
        "/api/v1/admin/guard/devices", headers=_auth_header(admin_token)
    )
    assert devices_after.status_code == 200
    assert all(item["id"] != device_id for item in devices_after.json())

    live_after = client.get("/api/v1/admin/guard/live-map", headers=_auth_header(admin_token))
    assert live_after.status_code == 200
    assert all(item["id"] != device_id for item in live_after.json()["devices"])

    delete_again = client.delete(
        f"/api/v1/admin/guard/devices/{device_id}",
        headers=_auth_header(admin_token),
    )
    assert delete_again.status_code == 404


def test_production_config_validation():
    from cryptography.fernet import Fernet

    from app.core.config import Settings

    insecure = Settings(app_env="production", _env_file=None)
    with pytest.raises(RuntimeError, match="Insecure production configuration"):
        insecure.validate_for_environment()

    secure = Settings(
        app_env="production",
        _env_file=None,
        jwt_secret="x" * 48,
        field_encryption_key=Fernet.generate_key().decode(),
        database_url="postgresql+psycopg://guardian:strong-password@db:5432/guardian",
    )
    secure.validate_for_environment()


def test_llm_provider_fallback_behavior():
    from app.ai.provider import LLMRouter
    from app.core.config import Settings

    s = Settings(
        groq_api_key="test-groq-key",
        gemini_api_key="test-gemini-key",
        llm_primary_provider="groq",
        llm_fallback_provider="gemini",
        llm_allow_sensitive_fallback=True,
    )
    router = LLMRouter(settings=s)
    with (
        patch.object(router.providers["groq"], "generate_text", new=AsyncMock(side_effect=RuntimeError("Groq 503"))),
        patch.object(
            router.providers["gemini"],
            "generate_text",
            new=AsyncMock(
                return_value=LLMResult(
                    text="Recovered via Gemini",
                    provider="gemini",
                    model="gemini-2.5-flash",
                )
            ),
        ),
    ):
        res = asyncio.run(
            router.generate(
                user_prompt="How to block SIM?",
                deterministic_fallback_text="Fallback text",
                contains_sensitive_incident_data=False,
            )
        )
        assert res.provider == "gemini"
        assert res.used_fallback is True
        assert res.text == "Recovered via Gemini"


def test_device_diagnostics_ingest_and_live_tail(client: TestClient):
    batch = {
        "device_id": "did-test-device-001",
        "device_label": "Test Pixel",
        "tester_name": "Tester One",
        "session_id": "sess-test-001",
        "app_version": "1.1.0",
        "android_version": "Android 15 (API 35)",
        "logs": [
            {
                "client_log_id": "log-0001",
                "level": "info",
                "tag": "trigger",
                "message": "Chat keyword matched; starting alarm",
                "metadata": {"package": "com.whatsapp", "matched": "true"},
                "occurred_at": datetime.now(timezone.utc).isoformat(),
            },
            {
                "client_log_id": "log-0002",
                "level": "warn",
                "tag": "trigger",
                "message": "Keyword matched but Guard is disarmed",
                "metadata": {"package": "com.whatsapp", "armed": "false"},
                "occurred_at": datetime.now(timezone.utc).isoformat(),
            },
        ],
    }

    denied = client.post("/api/v1/diagnostics/logs", json=batch)
    assert denied.status_code == 401

    accepted = client.post(
        "/api/v1/diagnostics/logs",
        json=batch,
        headers={"X-Guard-Log-Key": "test-guard-log-key"},
    )
    assert accepted.status_code == 200, accepted.text
    body = accepted.json()
    assert body["accepted"] == 2
    assert body["duplicates"] == 0
    assert body["stored_file"]

    duplicate = client.post(
        "/api/v1/diagnostics/logs",
        json=batch,
        headers={"X-Guard-Log-Key": "test-guard-log-key"},
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["accepted"] == 0
    assert duplicate.json()["duplicates"] == 2

    user_login = client.post(
        "/api/v1/auth/register",
        json={
            "email": "diagnostics-user@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Diagnostics User",
        },
    )
    assert user_login.status_code == 201
    forbidden = client.get(
        "/api/v1/diagnostics/logs",
        headers=_auth_header(user_login.json()["access_token"]),
    )
    assert forbidden.status_code == 403

    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    tail = client.get(
        "/api/v1/diagnostics/logs?tester=Tester%20One",
        headers=admin_headers,
    )
    assert tail.status_code == 200, tail.text
    logs = tail.json()["logs"]
    assert len(logs) == 2
    assert all(log["tester_name"] == "Tester One" for log in logs)
    assert {log["level"] for log in logs} == {"info", "warn"}
    assert any(log["metadata"].get("package") == "com.whatsapp" for log in logs)
    assert all(
        log["received_at"].endswith(("Z", "+00:00"))
        and log["occurred_at"].endswith(("Z", "+00:00"))
        for log in logs
    )

    server_time = tail.json()["server_time"]
    no_new = client.get(
        "/api/v1/diagnostics/logs",
        params={"after": server_time, "tester": "Tester One"},
        headers=admin_headers,
    )
    assert no_new.status_code == 200, no_new.text
    assert no_new.json()["logs"] == []

    replay = client.get(
        "/api/v1/diagnostics/logs",
        params={"after": "2000-01-01T00:00:00+00:00", "tester": "Tester One"},
        headers=admin_headers,
    )
    assert replay.status_code == 200, replay.text
    assert len(replay.json()["logs"]) == 2

    cleared = client.delete(
        "/api/v1/diagnostics/logs?tester=Tester%20One",
        headers=admin_headers,
    )
    assert cleared.status_code == 200
    assert cleared.json()["deleted"] == 2


def test_guard_capture_media_upload_and_expiring_view(client: TestClient):
    from urllib.parse import urlparse

    from app.models.entities import GuardCaptureSession

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "capture-photos@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Capture Photos",
        },
    )
    assert reg.status_code == 201
    headers = _auth_header(reg.json()["access_token"])

    rear_jpeg = b"\xff\xd8\xff\xe0" + b"rear" * 64
    front_jpeg = b"\xff\xd8\xff\xe0" + b"front" * 64

    unauth = client.post(
        "/api/v1/guard/media/sessions",
        files={"rear": ("rear.jpg", rear_jpeg, "image/jpeg")},
    )
    assert unauth.status_code == 401

    created = client.post(
        "/api/v1/guard/media/sessions",
        headers=headers,
        data={
            "device_fingerprint": "capture-test-device",
            "captured_at": "2026-12-09T10:00:00Z",
        },
        files={
            "rear": ("rear.jpg", rear_jpeg, "image/jpeg"),
            "front": ("front.jpg", front_jpeg, "image/jpeg"),
        },
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["media_count"] == 2
    assert body["expires_at"].endswith(("Z", "+00:00"))

    view_path = urlparse(body["view_url"]).path
    assert view_path.startswith("/api/v1/guard/media/")
    view_token = view_path.rsplit("/", 1)[-1]

    page = client.get(view_path)
    assert page.status_code == 200
    assert "Guardian intruder photos" in page.text
    assert "Rear camera" in page.text and "Front camera" in page.text
    assert page.headers["cache-control"] == "no-store"

    db = SessionLocal()
    try:
        session = (
            db.query(GuardCaptureSession)
            .filter(GuardCaptureSession.view_token == view_token)
            .first()
        )
        assert session is not None
        media_ids = {item.camera: item.id for item in session.media}
        session_id = session.id
    finally:
        db.close()
    assert set(media_ids) == {"rear", "front"}

    image = client.get(f"{view_path}/{media_ids['rear']}")
    assert image.status_code == 200
    assert image.headers["content-type"] == "image/jpeg"
    assert image.headers["x-content-type-options"] == "nosniff"
    assert image.content == rear_jpeg

    wrong_media = client.get(f"{view_path}/does-not-exist")
    assert wrong_media.status_code == 404

    not_jpeg = client.post(
        "/api/v1/guard/media/sessions",
        headers=headers,
        files={"rear": ("rear.jpg", b"not-a-jpeg", "image/jpeg")},
    )
    assert not_jpeg.status_code == 415

    oversized = client.post(
        "/api/v1/guard/media/sessions",
        headers=headers,
        files={
            "rear": (
                "rear.jpg",
                b"\xff\xd8\xff\xe0" + b"0" * (2 * 1024 * 1024),
                "image/jpeg",
            )
        },
    )
    assert oversized.status_code == 413

    empty = client.post(
        "/api/v1/guard/media/sessions",
        headers=headers,
    )
    assert empty.status_code == 400

    db = SessionLocal()
    try:
        session = db.get(GuardCaptureSession, session_id)
        session.expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()
    finally:
        db.close()

    expired_page = client.get(view_path)
    assert expired_page.status_code == 404
    expired_image = client.get(f"{view_path}/{media_ids['front']}")
    assert expired_image.status_code == 404


def test_guard_device_ownership_follows_current_account(client: TestClient):
    first = client.post(
        "/api/v1/auth/register",
        json={
            "email": "device-claim-first@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Device First",
        },
    )
    assert first.status_code == 201
    first_headers = _auth_header(first.json()["access_token"])

    fingerprint = "reinstall-same-phone-fingerprint"
    initial = client.post(
        "/api/v1/guard/devices/heartbeat",
        headers=first_headers,
        json={"device_fingerprint": fingerprint, "label": "Old account phone"},
    )
    assert initial.status_code == 200, initial.text
    device_id = initial.json()["device_id"]

    second = client.post(
        "/api/v1/auth/register",
        json={
            "email": "device-claim-second@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Device Second",
        },
    )
    assert second.status_code == 201
    second_headers = _auth_header(second.json()["access_token"])

    reclaimed = client.post(
        "/api/v1/guard/devices/heartbeat",
        headers=second_headers,
        json={"device_fingerprint": fingerprint, "label": "Reinstalled phone"},
    )
    assert reclaimed.status_code == 200, reclaimed.text
    assert reclaimed.json()["device_id"] == device_id

    location = client.post(
        "/api/v1/guard/location",
        headers=second_headers,
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.8103,
            "longitude": 90.4125,
            "accuracy_meters": 15.0,
            "source": "emergency",
        },
    )
    assert location.status_code == 200, location.text

    media = client.post(
        "/api/v1/guard/media/sessions",
        headers=second_headers,
        data={"device_fingerprint": fingerprint},
        files={"rear": ("rear.jpg", b"\xff\xd8\xff\xe0" + b"rear" * 32, "image/jpeg")},
    )
    assert media.status_code == 201, media.text
    assert media.json()["media_count"] == 1


def test_guard_capture_view_url_prefers_public_base_url(client: TestClient):
    from urllib.parse import urlparse

    from app.core.config import get_settings

    settings = get_settings()
    original = settings.public_base_url
    settings.public_base_url = "https://guardian-api-edy8.onrender.com"
    try:
        reg = client.post(
            "/api/v1/auth/register",
            json={
                "email": "capture-public-url@example.com",
                "password": "StrongPassword!2026",
                "full_name": "Public URL",
            },
        )
        assert reg.status_code == 201
        headers = _auth_header(reg.json()["access_token"])

        created = client.post(
            "/api/v1/guard/media/sessions",
            headers=headers,
            files={"rear": ("rear.jpg", b"\xff\xd8\xff\xe0" + b"rear" * 16, "image/jpeg")},
        )
        assert created.status_code == 201, created.text
        view_url = created.json()["view_url"]
        assert view_url.startswith("https://guardian-api-edy8.onrender.com/api/v1/guard/media/")

        view_path = urlparse(view_url).path
        page = client.get(view_path)
        assert page.status_code == 200
        assert "Guardian intruder photos" in page.text
    finally:
        settings.public_base_url = original


def test_autopilot_admin_lifecycle_and_guardrails(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    headers = _auth_header(admin_login.json()["access_token"])

    # The autopilot must start disarmed and the safety rails must be locked off.
    settings = client.get("/api/v1/admin/autopilot/settings", headers=headers)
    assert settings.status_code == 200, settings.text
    config = settings.json()
    assert config["autonomy"] == "draft"
    assert config["allow_paid_fallback"] is False
    assert config["auto_location_ping"] is False
    assert config["provider"] == "gemini"
    assert config["takeover_cycle_seconds"] == 15

    original_cycle = config["takeover_cycle_seconds"]
    original_calls = config["daily_call_budget"]
    updated = client.put(
        "/api/v1/admin/autopilot/settings",
        headers=headers,
        json={"takeover_cycle_seconds": 20, "daily_call_budget": 55},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["takeover_cycle_seconds"] == 20
    assert updated.json()["daily_call_budget"] == 55
    # The DTO rejects values outside the safe range.
    assert (
        client.put(
            "/api/v1/admin/autopilot/settings",
            headers=headers,
            json={"takeover_cycle_seconds": 1},
        ).status_code
        == 422
    )
    client.put(
        "/api/v1/admin/autopilot/settings",
        headers=headers,
        json={
            "takeover_cycle_seconds": original_cycle,
            "daily_call_budget": original_calls,
        },
    )

    status = client.get("/api/v1/admin/autopilot/status", headers=headers)
    assert status.status_code == 200, status.text
    body = status.json()
    assert body["armed"] is False
    assert body["usage"]["free_requests_per_day"] == 500
    assert body["usage"]["free_requests_per_minute"] == 15

    engaged = client.post("/api/v1/admin/autopilot/engage", headers=headers)
    assert engaged.status_code == 200, engaged.text
    assert engaged.json()["armed"] is True
    assert engaged.json()["engaged_at"]
    assert any(entry["kind"] == "engaged" for entry in engaged.json()["activity"])

    armed_status = client.get("/api/v1/admin/autopilot/status", headers=headers)
    assert armed_status.status_code == 200
    assert armed_status.json()["armed"] is True

    disengaged = client.post("/api/v1/admin/autopilot/disengage", headers=headers)
    assert disengaged.status_code == 200, disengaged.text
    assert disengaged.json()["armed"] is False
    assert any(entry["kind"] == "handover" for entry in disengaged.json()["activity"])

    # Non-admins cannot read or arm the autopilot.
    reviewer = client.post(
        "/api/v1/auth/register",
        json={
            "email": "autopilot-guard-user@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Autopilot Guard User",
        },
    )
    assert reviewer.status_code == 201
    reviewer_headers = _auth_header(reviewer.json()["access_token"])
    assert client.get("/api/v1/admin/autopilot/status", headers=reviewer_headers).status_code == 403
    assert client.post("/api/v1/admin/autopilot/engage", headers=reviewer_headers).status_code == 403


def test_autopilot_budget_guard_and_provider_pricing():
    from app.ai.provider import estimate_cost_usd
    from app.models.entities import AIInteraction
    from app.services import autopilot as autopilot_service

    # Free-tier defaults must still produce informational paid-tier costs.
    assert estimate_cost_usd("gemini-3.5-flash-lite", 1_000_000, 0) == pytest.approx(0.30)
    assert estimate_cost_usd("gemini-3.5-flash-lite", 0, 1_000_000) == pytest.approx(2.50)
    assert estimate_cost_usd("openai/gpt-oss-20b", 1_000_000, 0) == pytest.approx(0.075)
    assert estimate_cost_usd("not-a-real-model", 1_000, 1_000) == 0.0

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    try:
        cfg = autopilot_service.get_autopilot_config(db)
        original_calls = cfg.daily_call_budget
        original_tokens = cfg.daily_token_budget
        original_interval = cfg.min_llm_interval_seconds
        calls_before, _ = autopilot_service._autopilot_usage(
            db, datetime.now(timezone.utc)
        )
        expected_calls = calls_before + 1

        cfg.daily_call_budget = expected_calls
        cfg.daily_token_budget = 1000
        cfg.min_llm_interval_seconds = 0
        db.add(
            AIInteraction(
                user_id=None,
                feature="autopilot_test_budget",
                provider="gemini",
                model_name="gemini-3.5-flash-lite",
                used_fallback=False,
                latency_ms=1.0,
                prompt_tokens=700,
                completion_tokens=400,
                status="success",
            )
        )
        db.commit()

        assert (
            autopilot_service.budget_block_reason(db, cfg, datetime.now(timezone.utc))
            == f"daily call budget reached ({expected_calls}/{expected_calls})"
        )
        cfg.daily_call_budget = 50
        db.commit()
        reason = autopilot_service.budget_block_reason(db, cfg, datetime.now(timezone.utc))
        assert reason is not None and "token budget" in reason
    finally:
        from app.models.entities import AIInteraction as InteractionModel

        db.query(InteractionModel).filter(
            InteractionModel.feature == "autopilot_test_budget",
            InteractionModel.created_at >= started,
        ).delete(synchronize_session=False)
        cfg = autopilot_service.get_autopilot_config(db)
        cfg.daily_call_budget = original_calls
        cfg.daily_token_budget = original_tokens
        cfg.min_llm_interval_seconds = original_interval
        db.commit()
        db.close()


def test_autopilot_cursor_skips_old_events_and_disarms_cleanly():
    from app.models.entities import (
        AIInteraction,
        AuditLog,
        AutopilotActivity,
        GuardDevice,
        GuardEvent,
        User,
    )
    from app.services import autopilot as autopilot_service

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    admin = db.query(User).filter(User.role == "admin").first()
    assert admin is not None
    device = GuardDevice(
        user_id=admin.id,
        device_fingerprint=f"autopilot-test-{int(started.timestamp())}",
        label="Autopilot test device",
        armed=False,
        last_seen_at=started,
    )
    db.add(device)
    db.commit()
    cfg = autopilot_service.get_autopilot_config(db)
    originals = {
        "enabled": cfg.enabled,
        "autonomy": cfg.autonomy,
        "notify_admins": cfg.notify_admins,
        "min_llm_interval_seconds": cfg.min_llm_interval_seconds,
        "daily_call_budget": cfg.daily_call_budget,
        "daily_token_budget": cfg.daily_token_budget,
        "event_cursor_at": cfg.event_cursor_at,
        "incident_scan_at": cfg.incident_scan_at,
    }
    try:
        cfg.enabled = True
        cfg.autonomy = "observe"
        cfg.notify_admins = False
        cfg.min_llm_interval_seconds = 0
        cfg.daily_call_budget = 1000
        cfg.daily_token_budget = 2_000_000
        now = datetime.now(timezone.utc)
        cfg.event_cursor_at = now - timedelta(seconds=10)
        cfg.incident_scan_at = now
        db.add(
            GuardEvent(
                device_id=device.id,
                user_id=admin.id,
                client_event_id="autopilot-old-event",
                event_type="guard_trigger",
                severity="critical",
                note="Old event that predates the engage cursor",
                occurred_at=now - timedelta(minutes=5),
            )
        )
        db.commit()

        before = db.query(AutopilotActivity).count()
        asyncio.run(autopilot_service.run_tick(db))
        assert db.query(AutopilotActivity).count() == before

        new_event = GuardEvent(
            device_id=device.id,
            user_id=admin.id,
            client_event_id="autopilot-new-event",
            event_type="guard_trigger",
            severity="critical",
            note="New critical event after the engage cursor",
            occurred_at=datetime.now(timezone.utc),
        )
        db.add(new_event)
        db.commit()

        asyncio.run(autopilot_service.run_tick(db))
        triage_count = (
            db.query(AutopilotActivity)
            .filter(
                AutopilotActivity.kind == "triage",
                AutopilotActivity.created_at >= started,
            )
            .count()
        )
        assert triage_count == 1
        db.refresh(cfg)
        assert cfg.last_tick_at is not None

        # A second tick with no new events must not duplicate the triage entry.
        asyncio.run(autopilot_service.run_tick(db))
        triage_count = (
            db.query(AutopilotActivity)
            .filter(
                AutopilotActivity.kind == "triage",
                AutopilotActivity.created_at >= started,
            )
            .count()
        )
        assert triage_count == 1
    finally:
        db.query(AutopilotActivity).filter(AutopilotActivity.created_at >= started).delete(
            synchronize_session=False
        )
        db.query(AIInteraction).filter(
            AIInteraction.feature.like("autopilot_%"),
            AIInteraction.created_at >= started,
        ).delete(synchronize_session=False)
        db.query(AuditLog).filter(
            AuditLog.action.like("autopilot.%"),
            AuditLog.created_at >= started,
        ).delete(synchronize_session=False)
        db.query(GuardEvent).filter(GuardEvent.device_id == device.id).delete(
            synchronize_session=False
        )
        db.query(GuardDevice).filter(GuardDevice.id == device.id).delete(synchronize_session=False)
        cfg = autopilot_service.get_autopilot_config(db)
        cfg.enabled = originals["enabled"]
        cfg.autonomy = originals["autonomy"]
        cfg.notify_admins = originals["notify_admins"]
        cfg.min_llm_interval_seconds = originals["min_llm_interval_seconds"]
        cfg.daily_call_budget = originals["daily_call_budget"]
        cfg.daily_token_budget = originals["daily_token_budget"]
        cfg.event_cursor_at = originals["event_cursor_at"]
        cfg.incident_scan_at = originals["incident_scan_at"]
        db.commit()
        db.close()

def test_llm_router_orders_providers_and_parses_fenced_json():
    from app.ai.provider import LLMRouter, _parse_json_object
    from app.core.config import Settings

    settings = Settings(
        groq_api_key="test-groq",
        gemini_api_key="test-gemini",
        llm_primary_provider="gemini",
        llm_fallback_provider="gemini",
    )
    router = LLMRouter(settings)
    assert [provider.name for provider in router._ordered_providers()] == ["gemini", "groq"]
    assert [provider.name for provider in router._ordered_providers("groq")] == ["groq", "gemini"]
    assert _parse_json_object('```json\n{"urgency": "high"}\n```') == {"urgency": "high"}
    with pytest.raises(ValueError):
        _parse_json_object("not json at all")


def test_llm_router_survives_malformed_provider_payloads():
    from app.ai.provider import LLMResult, LLMRouter
    from app.core.config import Settings

    class _MalformedProvider:
        name = "gemini"

        async def generate_text(self, **_: object) -> LLMResult:
            raise TypeError("response payload shape changed")

    class _HealthyProvider:
        name = "groq"

        async def generate_text(self, **_: object) -> LLMResult:
            return LLMResult(text="ok", provider="groq", model="openai/gpt-oss-20b")

    settings = Settings(
        groq_api_key="test-groq",
        gemini_api_key="test-gemini",
        llm_primary_provider="gemini",
        llm_fallback_provider="groq",
    )
    router = LLMRouter(settings)
    router.providers = {"gemini": _MalformedProvider(), "groq": _HealthyProvider()}
    result = asyncio.run(
        router.generate(
            user_prompt="digest",
            deterministic_fallback_text="fallback",
        )
    )
    assert result.provider == "groq"
    assert result.used_fallback is True
    assert result.text == "ok"


def test_autopilot_provider_defaults_and_utc_iso():
    from types import SimpleNamespace

    from app.api.v1.admin import _iso
    from app.services import autopilot as autopilot_service

    assert _iso(datetime(2026, 12, 10, 12, 0, 0)).endswith("+00:00")

    groq_cfg = SimpleNamespace(
        provider="groq",
        model="openai/gpt-oss-120b",
        fallback_model="openai/gpt-oss-20b",
    )
    overrides = autopilot_service._model_overrides(groq_cfg)
    assert overrides["groq"] == "openai/gpt-oss-120b"
    assert overrides["gemini"].startswith("gemini-")


def test_autopilot_disengage_is_idempotent_and_handover_times_out():
    from app.models.entities import AuditLog, AutopilotActivity, User
    from app.services import autopilot as autopilot_service

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    admin = db.query(User).filter(User.role == "admin").first()
    assert admin is not None
    cfg = autopilot_service.get_autopilot_config(db)
    originals = {
        "enabled": cfg.enabled,
        "last_engaged_at": cfg.last_engaged_at,
        "last_disengaged_at": cfg.last_disengaged_at,
    }
    try:
        cfg.enabled = True
        cfg.last_engaged_at = started
        cfg.last_disengaged_at = None
        db.commit()
        handovers_before = (
            db.query(AutopilotActivity)
            .filter(AutopilotActivity.kind == "handover")
            .count()
        )

        async def _slow_handover(*_: object, **__: object) -> str:
            raise asyncio.TimeoutError()

        with patch.object(autopilot_service, "build_handover", new=_slow_handover):
            asyncio.run(autopilot_service.disengage(db, admin))
        assert cfg.enabled is False
        handovers_after = (
            db.query(AutopilotActivity)
            .filter(AutopilotActivity.kind == "handover")
            .count()
        )
        assert handovers_after == handovers_before + 1

        # A second disarm is a no-op, not a duplicate handover.
        asyncio.run(autopilot_service.disengage(db, admin))
        assert (
            db.query(AutopilotActivity)
            .filter(AutopilotActivity.kind == "handover")
            .count()
            == handovers_after
        )
    finally:
        db.query(AutopilotActivity).filter(AutopilotActivity.created_at >= started).delete(
            synchronize_session=False
        )
        db.query(AuditLog).filter(
            AuditLog.action.like("autopilot.%"),
            AuditLog.created_at >= started,
        ).delete(synchronize_session=False)
        cfg = autopilot_service.get_autopilot_config(db)
        cfg.enabled = originals["enabled"]
        cfg.last_engaged_at = originals["last_engaged_at"]
        cfg.last_disengaged_at = originals["last_disengaged_at"]
        db.commit()
        db.close()


def test_autopilot_gd_draft_respects_budget_and_action_cap_counts_successes():
    from types import SimpleNamespace

    from app.models.entities import AutopilotActivity
    from app.services import autopilot as autopilot_service

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    cfg = autopilot_service.get_autopilot_config(db)
    originals = {
        "enabled": cfg.enabled,
        "autonomy": cfg.autonomy,
        "auto_gd_draft": cfg.auto_gd_draft,
        "daily_call_budget": cfg.daily_call_budget,
        "max_actions_per_hour": cfg.max_actions_per_hour,
    }
    incident = SimpleNamespace(id="autopilot-budget-missing-incident")
    try:

        cfg.enabled = True
        cfg.autonomy = "draft"
        cfg.auto_gd_draft = True
        cfg.daily_call_budget = 0
        cfg.max_actions_per_hour = 10
        db.add(
            AutopilotActivity(
                kind="gd_draft",
                title="warning action",
                status="warning",
                incident_id=incident.id,
            )
        )
        db.add(
            AutopilotActivity(
                kind="checkin",
                title="successful action",
                status="success",
                incident_id=incident.id,
            )
        )
        db.commit()

        with patch.object(
            autopilot_service, "enhance_case_file", new=AsyncMock()
        ) as mocked_enhance:
            draft = asyncio.run(
                autopilot_service._draft_gd(
                    db,
                    cfg,
                    incident,
                    datetime.now(timezone.utc),
                    "budget test",
                )
            )
        assert draft is None
        mocked_enhance.assert_not_awaited()
        assert autopilot_service._actions_last_hour(db, datetime.now(timezone.utc)) == 1

        db.query(AutopilotActivity).filter(
            AutopilotActivity.title == "successful action"
        ).delete(synchronize_session=False)
        db.commit()
        assert autopilot_service._actions_last_hour(db, datetime.now(timezone.utc)) == 0
    finally:
        db.query(AutopilotActivity).filter(AutopilotActivity.created_at >= started).delete(
            synchronize_session=False
        )
        cfg = autopilot_service.get_autopilot_config(db)
        cfg.enabled = originals["enabled"]
        cfg.autonomy = originals["autonomy"]
        cfg.auto_gd_draft = originals["auto_gd_draft"]
        cfg.daily_call_budget = originals["daily_call_budget"]
        cfg.max_actions_per_hour = originals["max_actions_per_hour"]
        db.commit()
        db.close()


def test_autopilot_cursor_survives_scan_failure():
    from app.models.entities import (
        AIInteraction,
        AutopilotActivity,
        GuardDevice,
        GuardEvent,
        User,
    )
    from app.services import autopilot as autopilot_service

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    admin = db.query(User).filter(User.role == "admin").first()
    assert admin is not None
    device = GuardDevice(
        user_id=admin.id,
        device_fingerprint=f"autopilot-scan-failure-{int(started.timestamp())}",
        label="Scan failure device",
        armed=False,
        last_seen_at=started,
    )
    db.add(device)
    db.commit()
    cfg = autopilot_service.get_autopilot_config(db)
    originals = {
        "enabled": cfg.enabled,
        "autonomy": cfg.autonomy,
        "notify_admins": cfg.notify_admins,
        "min_llm_interval_seconds": cfg.min_llm_interval_seconds,
        "daily_call_budget": cfg.daily_call_budget,
        "daily_token_budget": cfg.daily_token_budget,
        "event_cursor_at": cfg.event_cursor_at,
        "incident_scan_at": cfg.incident_scan_at,
    }
    try:
        now = datetime.now(timezone.utc)
        cfg.enabled = True
        cfg.autonomy = "observe"
        cfg.notify_admins = False
        cfg.min_llm_interval_seconds = 0
        cfg.daily_call_budget = 1000
        cfg.daily_token_budget = 2_000_000
        cfg.event_cursor_at = now - timedelta(seconds=5)
        cfg.incident_scan_at = now - timedelta(minutes=15)
        event = GuardEvent(
            device_id=device.id,
            user_id=admin.id,
            client_event_id="autopilot-scan-failure-event",
            event_type="guard_trigger",
            severity="critical",
            note="Cursor must advance even when a scan fails",
            occurred_at=now,
        )
        db.add(event)
        db.commit()

        with patch.object(
            autopilot_service,
            "_scan_active_incidents",
            new=AsyncMock(side_effect=RuntimeError("scan exploded")),
        ):
            asyncio.run(autopilot_service.run_tick(db))

        triage_count = (
            db.query(AutopilotActivity)
            .filter(
                AutopilotActivity.kind == "triage",
                AutopilotActivity.created_at >= started,
            )
            .count()
        )
        assert triage_count == 1
        db.refresh(cfg)
        assert cfg.last_tick_at is not None
        assert cfg.incident_scan_at is not None
        assert autopilot_service._as_utc(cfg.event_cursor_at) >= event.occurred_at

        # The persisted cursor prevents a replay on the next tick.
        with patch.object(
            autopilot_service,
            "_scan_active_incidents",
            new=AsyncMock(side_effect=RuntimeError("scan exploded")),
        ):
            asyncio.run(autopilot_service.run_tick(db))
        triage_after = (
            db.query(AutopilotActivity)
            .filter(
                AutopilotActivity.kind == "triage",
                AutopilotActivity.created_at >= started,
            )
            .count()
        )
        assert triage_after == 1
    finally:
        db.query(AutopilotActivity).filter(AutopilotActivity.created_at >= started).delete(
            synchronize_session=False
        )
        db.query(AIInteraction).filter(
            AIInteraction.feature.like("autopilot_%"),
            AIInteraction.created_at >= started,
        ).delete(synchronize_session=False)
        db.query(GuardEvent).filter(GuardEvent.device_id == device.id).delete(
            synchronize_session=False
        )
        db.query(GuardDevice).filter(GuardDevice.id == device.id).delete(synchronize_session=False)
        cfg = autopilot_service.get_autopilot_config(db)
        cfg.enabled = originals["enabled"]
        cfg.autonomy = originals["autonomy"]
        cfg.notify_admins = originals["notify_admins"]
        cfg.min_llm_interval_seconds = originals["min_llm_interval_seconds"]
        cfg.daily_call_budget = originals["daily_call_budget"]
        cfg.daily_token_budget = originals["daily_token_budget"]
        cfg.event_cursor_at = originals["event_cursor_at"]
        cfg.incident_scan_at = originals["incident_scan_at"]
        db.commit()
        db.close()


def test_llm_router_429_cooldown_skips_provider_then_falls_back():
    import httpx

    from app.ai import provider as provider_module
    from app.ai.provider import LLMResult, LLMRouter
    from app.core.config import Settings

    class _RateLimitedProvider:
        name = "gemini"
        calls = 0

        async def generate_text(self, **_: object) -> LLMResult:
            self.calls += 1
            request = httpx.Request("POST", "https://example.test/gemini")
            response = httpx.Response(429, request=request, headers={"retry-after": "30"})
            raise httpx.HTTPStatusError("429 Too Many Requests", request=request, response=response)

    class _HealthyProvider:
        name = "groq"

        async def generate_text(self, **_: object) -> LLMResult:
            return LLMResult(text="ok", provider="groq", model="openai/gpt-oss-20b")

    settings = Settings(
        groq_api_key="test-groq",
        gemini_api_key="test-gemini",
        llm_primary_provider="gemini",
        llm_fallback_provider="groq",
    )
    rate_limited = _RateLimitedProvider()
    router = LLMRouter(settings)
    router.providers = {"gemini": rate_limited, "groq": _HealthyProvider()}
    try:
        result = asyncio.run(
            router.generate(
                user_prompt="digest",
                deterministic_fallback_text="fallback",
                preferred_provider="gemini",
            )
        )
        assert result.provider == "groq"
        assert result.used_fallback is True
        assert rate_limited.calls == 1
        assert provider_module.provider_is_cooling_down("gemini")

        # Cooldown skips the rate-limited provider entirely on the next call.
        second = asyncio.run(
            router.generate(
                user_prompt="digest",
                deterministic_fallback_text="fallback",
                preferred_provider="gemini",
            )
        )
        assert second.provider == "groq"
        assert rate_limited.calls == 1
    finally:
        provider_module._PROVIDER_COOLDOWN_UNTIL.pop("gemini", None)
def test_emergency_contact_sync_mock_escalation_and_secure_pdf(client: TestClient):
    from app.models.entities import (
        AuditLog,
        AutopilotConfig,
        EmergencyContactAlert,
        GuardDevice,
        Incident,
        ReportDraft,
        TrustedContact,
        User,
    )
    from app.services import autopilot as autopilot_service
    from app.services import emergency_contact as emergency_service
    from app.services.case_file import build_structured_payload

    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "emergency-contact-owner@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Emergency Contact Owner",
        },
    )
    assert reg.status_code == 201
    owner_headers = _auth_header(reg.json()["access_token"])

    incident_resp = client.post(
        "/api/v1/incidents",
        headers=owner_headers,
        json={
            "client_incident_id": "emergency-contact-incident-001",
            "category": "snatching",
            "status": "active",
            "title": "Emergency contact test incident",
            "description": "Phone was taken near the emergency contact test location.",
            "device_brand": "Samsung",
            "device_model": "Galaxy A54",
            "imei": "356938035643809",
        },
    )
    assert incident_resp.status_code == 201, incident_resp.text
    incident_id = incident_resp.json()["id"]

    first = client.put(
        "/api/v1/contacts/emergency-contact-001",
        headers=owner_headers,
        json={
            "client_contact_id": "emergency-contact-001",
            "name": "Ayesha Rahman",
            "relationship_label": "Sister",
            "phone": "01712345678",
            "preferred_language": "bn",
            "emergency_consent": True,
            "notify_sms_consent": True,
        },
    )
    assert first.status_code == 200, first.text
    assert first.json()["is_primary_emergency"] is True
    assert first.json()["phone_masked"].endswith("5678")

    second = client.put(
        "/api/v1/contacts/emergency-contact-002",
        headers=owner_headers,
        json={
            "client_contact_id": "emergency-contact-002",
            "name": "Rahim Uddin",
            "relationship_label": "Brother",
            "phone": "01812345678",
            "preferred_language": "bn",
            "emergency_consent": True,
            "notify_sms_consent": True,
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["is_primary_emergency"] is True

    contacts = client.get("/api/v1/contacts", headers=owner_headers)
    assert contacts.status_code == 200
    by_name = {item["name"]: item for item in contacts.json()}
    assert by_name["Ayesha Rahman"]["is_primary_emergency"] is False
    assert by_name["Ayesha Rahman"]["phone"] is None
    assert by_name["Rahim Uddin"]["is_primary_emergency"] is True
    assert by_name["Rahim Uddin"]["preferred_language"] == "bn"
    assert by_name["Rahim Uddin"]["phone"] == "+8801812345678"

    reviewer_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "emergency-contact-reviewer@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Emergency Contact Reviewer",
        },
    )
    assert reviewer_reg.status_code == 201
    reviewer_id = reviewer_reg.json()["user_id"]
    reviewer_headers = _auth_header(reviewer_reg.json()["access_token"])
    role_update = client.patch(
        f"/api/v1/admin/users/{reviewer_id}/role",
        headers=admin_headers,
        json={"role": "reviewer"},
    )
    assert role_update.status_code == 200

    db = SessionLocal()
    started = datetime.now(timezone.utc)
    cfg = None
    originals = {}
    try:
        owner = db.query(User).filter(User.email == "emergency-contact-owner@example.com").first()
        incident = db.get(Incident, incident_id)
        contact = (
            db.query(TrustedContact)
            .filter(
                TrustedContact.user_id == owner.id,
                TrustedContact.client_contact_id == "emergency-contact-002",
            )
            .first()
        )
        assert owner is not None and incident is not None and contact is not None
        draft = ReportDraft(
            incident_id=incident.id,
            version=1,
            is_official_gd=False,
            structured_payload=build_structured_payload(db, incident),
            draft_text="DRAFT ONLY - test case file. Call 999 if the owner is in danger.",
            source="backend_ai",
            user_verified=False,
        )
        db.add(draft)
        db.commit()
        db.refresh(draft)

        cfg = autopilot_service.get_autopilot_config(db)
        originals = {
            "enabled": cfg.enabled,
            "autonomy": cfg.autonomy,
            "auto_emergency_contact": cfg.auto_emergency_contact,
            "max_actions_per_hour": cfg.max_actions_per_hour,
        }
        cfg.enabled = True
        cfg.autonomy = "draft"
        cfg.auto_emergency_contact = True
        cfg.max_actions_per_hour = 100
        db.commit()

        asyncio.run(
            autopilot_service._escalate_emergency_contact(
                db,
                cfg,
                incident,
                datetime.now(timezone.utc),
                "Emergency contact test escalation",
            )
        )
        alert = (
            db.query(EmergencyContactAlert)
            .filter(EmergencyContactAlert.incident_id == incident.id)
            .one()
        )
        assert alert.status == "ready"
        assert alert.provider == "mock"
        assert alert.voice_call_sid.startswith("MOCKCALL")
        assert alert.sms_message_sid.startswith("MOCKSMS")

        asyncio.run(
            autopilot_service._escalate_emergency_contact(
                db,
                cfg,
                incident,
                datetime.now(timezone.utc),
                "Duplicate escalation must be suppressed",
            )
        )
        assert (
            db.query(EmergencyContactAlert)
            .filter(EmergencyContactAlert.incident_id == incident.id)
            .count()
            == 1
        )

        masked = client.get(
            f"/api/v1/admin/incidents/{incident.id}/emergency-contact",
            headers=reviewer_headers,
        )
        assert masked.status_code == 200, masked.text
        assert masked.json()["contact"]["phone_masked"].endswith("5678")
        assert "phone_e164" not in masked.json()["contact"]
        reviewer_call = client.post(
            f"/api/v1/admin/incidents/{incident.id}/emergency-contact/call-intent",
            headers=reviewer_headers,
        )
        assert reviewer_call.status_code == 403

        admin_view = client.get(
            f"/api/v1/admin/incidents/{incident.id}/emergency-contact",
            headers=admin_headers,
        )
        assert admin_view.status_code == 200
        assert admin_view.json()["contact"]["alert"]["status"] == "ready"
        call_intent = client.post(
            f"/api/v1/admin/incidents/{incident.id}/emergency-contact/call-intent",
            headers=admin_headers,
        )
        assert call_intent.status_code == 200, call_intent.text
        assert call_intent.json()["phone_e164"] == "+8801812345678"
        assert (
            db.query(AuditLog)
            .filter(
                AuditLog.action == "admin.emergency_contact_revealed",
                AuditLog.created_at >= started,
            )
            .count()
            >= 1
        )

        lockdown_device = GuardDevice(
            user_id=owner.id,
            device_fingerprint=f"emergency-contact-lockdown-{int(started.timestamp())}",
            label="Emergency contact lockdown phone",
            armed=True,
            lockdown_active=True,
            last_seen_at=started,
        )
        db.add(lockdown_device)
        db.commit()
        db.refresh(lockdown_device)

        reviewer_device_call = client.post(
            f"/api/v1/admin/guard/devices/{lockdown_device.id}/emergency-contact/call-intent",
            headers=reviewer_headers,
        )
        assert reviewer_device_call.status_code == 403
        owner_device_call = client.post(
            f"/api/v1/admin/guard/devices/{lockdown_device.id}/emergency-contact/call-intent",
            headers=owner_headers,
        )
        assert owner_device_call.status_code == 403

        admin_device_call = client.post(
            f"/api/v1/admin/guard/devices/{lockdown_device.id}/emergency-contact/call-intent",
            headers=admin_headers,
        )
        assert admin_device_call.status_code == 200, admin_device_call.text
        assert admin_device_call.json()["phone_e164"] == "+8801812345678"
        assert admin_device_call.json()["device_id"] == lockdown_device.id
        assert admin_device_call.json()["incident_id"] is None
        device_audit = (
            db.query(AuditLog)
            .filter(
                AuditLog.action == "admin.emergency_contact_revealed",
                AuditLog.created_at >= started,
            )
            .order_by(AuditLog.created_at.desc())
            .first()
        )
        assert device_audit is not None
        assert device_audit.details.get("device_id") == lockdown_device.id

        lockdown_device.lockdown_active = False
        db.commit()
        not_locked = client.post(
            f"/api/v1/admin/guard/devices/{lockdown_device.id}/emergency-contact/call-intent",
            headers=admin_headers,
        )
        assert not_locked.status_code == 409
        lockdown_device.lockdown_active = True
        db.commit()

        token, token_hash = emergency_service._new_token()
        alert.link_token_hash = token_hash
        alert.link_expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
        db.commit()
        pdf_response = client.get(f"/api/v1/e/{token}")
        assert pdf_response.status_code == 200, pdf_response.text
        assert pdf_response.content.startswith(b"%PDF")
        assert "no-store" in pdf_response.headers["cache-control"]
        assert "356938035643809" not in pdf_response.text

        db.refresh(alert)
        assert alert.download_count >= 1
        alert.link_expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
        db.commit()
        expired = client.get(f"/api/v1/e/{token}")
        assert expired.status_code == 410
    finally:
        if cfg is not None:
            cfg.enabled = originals.get("enabled", False)
            cfg.autonomy = originals.get("autonomy", "draft")
            cfg.auto_emergency_contact = originals.get("auto_emergency_contact", False)
            cfg.max_actions_per_hour = originals.get("max_actions_per_hour", 6)
            db.commit()
        db.query(EmergencyContactAlert).filter(
            EmergencyContactAlert.incident_id == incident_id
        ).delete(synchronize_session=False)
        db.query(ReportDraft).filter(ReportDraft.incident_id == incident_id).delete(
            synchronize_session=False
        )
        db.query(TrustedContact).filter(
            TrustedContact.client_contact_id.in_(
                ["emergency-contact-001", "emergency-contact-002"]
            )
        ).delete(synchronize_session=False)
        db.query(Incident).filter(Incident.id == incident_id).delete(
            synchronize_session=False
        )
        db.query(AuditLog).filter(AuditLog.created_at >= started).delete(
            synchronize_session=False
        )
        db.commit()
        db.close()


def test_textbee_provider_status_and_sms_send():
    from types import SimpleNamespace

    from app.core.config import Settings
    from app.services import emergency_contact as ec

    settings = Settings(
        _env_file=None,
        emergency_provider="textbee",
        textbee_api_key="test-textbee-key",
        textbee_device_id="device-123",
    )

    class FakeResponse:
        status_code = 200

        def json(self):
            return {
                "data": {
                    "success": True,
                    "message": "queued",
                    "smsBatchId": "batch-001",
                }
            }

    captured: dict[str, object] = {}

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc_info):
            return False

        async def post(self, url, json=None, headers=None):
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers
            return FakeResponse()

    contact = SimpleNamespace(preferred_language="en")
    incident = SimpleNamespace(id="incident-textbee-0001")

    with patch.object(ec, "get_settings", return_value=settings):
        status = ec.provider_status()
        assert status["provider"] == "textbee"
        assert status["configured"] is True
        assert status["voice_sender_configured"] is False

        provider = ec.TextBeeEmergencyProvider()
        with patch.object(ec.httpx, "AsyncClient", FakeAsyncClient):
            result = asyncio.run(
                provider.sms(contact, incident, "+8801712345678", "Guardian AI test")
            )
        assert result.ok is True
        assert result.sid == "batch-001"
        assert str(captured["url"]).endswith("/api/v1/gateway/send-sms")
        assert captured["json"] == {
            "recipients": ["+8801712345678"],
            "message": "Guardian AI test",
            "deviceId": "device-123",
        }
        assert captured["headers"] == {"x-api-key": "test-textbee-key"}

        voice = asyncio.run(provider.call(contact, incident, "+8801712345678"))
        assert voice.ok is False
        assert voice.error_code == "textbee_voice_unsupported"
        assert voice.error_ignored is True

    unconfigured = Settings(_env_file=None, emergency_provider="textbee", textbee_api_key="")
    with patch.object(ec, "get_settings", return_value=unconfigured):
        assert ec.provider_status()["configured"] is False

def test_admin_can_permanently_delete_user(client: TestClient):
    from app.models.entities import (
        Incident as IncidentModel,
        Notification,
        TrustedContact,
        User,
    )

    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_id = admin_login.json()["user_id"]
    admin_headers = _auth_header(admin_login.json()["access_token"])

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "delete-forever@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Delete Forever",
        },
    )
    assert reg.status_code == 201
    user_id = reg.json()["user_id"]
    user_headers = _auth_header(reg.json()["access_token"])

    incident_resp = client.post(
        "/api/v1/incidents",
        headers=user_headers,
        json={
            "client_incident_id": "delete-forever-incident-001",
            "category": "snatching",
            "status": "active",
            "title": "Delete forever incident",
            "description": "Temporary incident owned by an account that will be purged.",
        },
    )
    assert incident_resp.status_code == 201, incident_resp.text

    contact_resp = client.put(
        "/api/v1/contacts/delete-forever-contact-001",
        headers=user_headers,
        json={
            "client_contact_id": "delete-forever-contact-001",
            "name": "Temporary Contact",
            "relationship_label": "Friend",
            "phone": "01712345678",
            "preferred_language": "en",
            "emergency_consent": True,
            "notify_sms_consent": True,
        },
    )
    assert contact_resp.status_code == 200, contact_resp.text

    db = SessionLocal()
    try:
        db.add(Notification(user_id=user_id, title="Temp", body="Temporary notification"))
        db.commit()
    finally:
        db.close()

    forbidden = client.delete(f"/api/v1/admin/users/{admin_id}", headers=user_headers)
    assert forbidden.status_code == 403

    self_delete = client.delete(f"/api/v1/admin/users/{admin_id}", headers=admin_headers)
    assert self_delete.status_code == 400

    missing = client.delete(
        "/api/v1/admin/users/00000000-0000-0000-0000-000000000000",
        headers=admin_headers,
    )
    assert missing.status_code == 404

    deleted = client.delete(f"/api/v1/admin/users/{user_id}", headers=admin_headers)
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["status"] == "deleted"
    assert deleted.json()["user_id"] == user_id

    relogin = client.post(
        "/api/v1/auth/login",
        json={"email": "delete-forever@example.com", "password": "StrongPassword!2026"},
    )
    assert relogin.status_code == 401

    listed = client.get("/api/v1/admin/users", headers=admin_headers)
    assert listed.status_code == 200
    assert all(item["id"] != user_id for item in listed.json())

    db = SessionLocal()
    try:
        assert db.get(User, user_id) is None
        assert db.query(TrustedContact).filter(TrustedContact.user_id == user_id).count() == 0
        assert db.query(IncidentModel).filter(IncidentModel.user_id == user_id).count() == 0
        assert db.query(Notification).filter(Notification.user_id == user_id).count() == 0
    finally:
        db.close()


def test_admin_can_block_and_unblock_user(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])
    admin_id = admin_login.json()["user_id"]

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "block-target@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Block Target",
        },
    )
    assert reg.status_code == 201
    user_id = reg.json()["user_id"]
    user_headers = _auth_header(reg.json()["access_token"])
    refresh_token = reg.json()["refresh_token"]

    self_block = client.post(
        f"/api/v1/admin/users/{admin_id}/block",
        headers=admin_headers,
        json={"reason": "should not work"},
    )
    assert self_block.status_code == 400

    blocked = client.post(
        f"/api/v1/admin/users/{user_id}/block",
        headers=admin_headers,
        json={"reason": "Abusive behavior"},
    )
    assert blocked.status_code == 200, blocked.text
    assert blocked.json()["is_active"] is False
    assert blocked.json()["blocked_reason"] == "Abusive behavior"

    relogin = client.post(
        "/api/v1/auth/login",
        json={"email": "block-target@example.com", "password": "StrongPassword!2026"},
    )
    assert relogin.status_code == 403
    assert relogin.json()["detail"] == "Account blocked by administrator"

    refresh = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_token})
    assert refresh.status_code == 403

    existing_token = client.get("/api/v1/users/me", headers=user_headers)
    assert existing_token.status_code == 401

    listed = client.get("/api/v1/admin/users", headers=admin_headers)
    assert listed.status_code == 200
    row = next(item for item in listed.json() if item["id"] == user_id)
    assert row["is_active"] is False
    assert row["blocked_reason"] == "Abusive behavior"

    unblocked = client.post(
        f"/api/v1/admin/users/{user_id}/unblock",
        headers=admin_headers,
    )
    assert unblocked.status_code == 200
    assert unblocked.json()["is_active"] is True

    relogin_after = client.post(
        "/api/v1/auth/login",
        json={"email": "block-target@example.com", "password": "StrongPassword!2026"},
    )
    assert relogin_after.status_code == 200

    block_again = client.post(
        f"/api/v1/admin/users/{user_id}/unblock",
        headers=admin_headers,
    )
    assert block_again.status_code == 409


def test_app_release_version_and_remote_config(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    publish = client.post(
        "/api/v1/admin/app/releases",
        headers=admin_headers,
        json={
            "version_code": 7,
            "version_name": "1.6.0",
            "min_supported_version_code": 7,
            "apk_url": "https://example.com/guardian-1.6.0.apk",
            "sha256": "a" * 64,
            "size_bytes": 12345678,
            "release_notes": "Admin app control test release",
            "is_active": True,
        },
    )
    assert publish.status_code == 201, publish.text
    release_id = publish.json()["id"]

    old_version = client.get("/api/v1/app/version?platform=android&version_code=6")
    assert old_version.status_code == 200
    payload = old_version.json()
    assert payload["update_available"] is True
    assert payload["force_update"] is True
    assert payload["min_supported_version_code"] == 7
    assert payload["latest"]["version_code"] == 7

    current = client.get("/api/v1/app/version?platform=android&version_code=7")
    assert current.status_code == 200
    assert current.json()["update_available"] is False
    assert current.json()["force_update"] is False

    updated = client.patch(
        f"/api/v1/admin/app/releases/{release_id}",
        headers=admin_headers,
        json={"is_active": False},
    )
    assert updated.status_code == 200
    inactive = client.get("/api/v1/app/version?platform=android&version_code=6")
    assert inactive.status_code == 200
    assert inactive.json()["latest"] is None
    assert inactive.json()["force_update"] is False

    config_patch = client.patch(
        "/api/v1/admin/app/config",
        headers=admin_headers,
        json={"values": {"command_poll_minutes": 20}},
    )
    assert config_patch.status_code == 200, config_patch.text
    public_config = client.get("/api/v1/app/config")
    assert public_config.status_code == 200
    assert public_config.json()["command_poll_minutes"] == 20

    bad_key = client.patch(
        "/api/v1/admin/app/config",
        headers=admin_headers,
        json={"values": {"unknown_flag": True}},
    )
    assert bad_key.status_code == 400

    restore = client.patch(
        "/api/v1/admin/app/config",
        headers=admin_headers,
        json={"values": {"command_poll_minutes": 15, "admin_messages_enabled": True}},
    )
    assert restore.status_code == 200


def test_admin_push_notifications_inbox_and_device_target(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "notify-target@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Notify Target",
        },
    )
    assert reg.status_code == 201
    user_id = reg.json()["user_id"]
    user_headers = _auth_header(reg.json()["access_token"])

    sent = client.post(
        "/api/v1/admin/notifications/send",
        headers=admin_headers,
        json={
            "target_type": "user",
            "target_id": user_id,
            "title": "Security notice",
            "body": "Please verify your emergency contacts.",
            "data": {"deeplink": "settings"},
        },
    )
    assert sent.status_code == 201, sent.text
    body = sent.json()
    assert body["recipients"] == 1
    assert body["fcm_configured"] is False

    inbox = client.get("/api/v1/notifications", headers=user_headers)
    assert inbox.status_code == 200
    items = inbox.json()["notifications"]
    assert len(items) == 1
    assert items[0]["title"] == "Security notice"
    assert items[0]["data"] == {"deeplink": "settings"}
    assert items[0]["is_read"] is False

    notification_id = items[0]["id"]
    marked = client.post(
        f"/api/v1/notifications/{notification_id}/read",
        headers=user_headers,
    )
    assert marked.status_code == 200
    unread = client.get("/api/v1/notifications?unread_only=true", headers=user_headers)
    assert unread.status_code == 200
    assert unread.json()["notifications"] == []

    rerun = client.post("/api/v1/notifications/read-all", headers=user_headers)
    assert rerun.status_code == 200

    fingerprint = "notify-device-target-0001"
    ping = client.post(
        "/api/v1/guard/location",
        headers=user_headers,
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.77,
            "longitude": 90.40,
            "source": "routine",
        },
    )
    assert ping.status_code == 200
    device_id = ping.json()["device_id"]

    device_send = client.post(
        "/api/v1/admin/notifications/send",
        headers=admin_headers,
        json={
            "target_type": "device",
            "target_id": device_id,
            "title": "Device message",
            "body": "This message targets one device.",
        },
    )
    assert device_send.status_code == 201, device_send.text
    assert device_send.json()["recipients"] == 1

    db = SessionLocal()
    try:
        from app.models.entities import Notification

        row = (
            db.query(Notification)
            .filter(
                Notification.user_id == user_id,
                Notification.title == "Device message",
            )
            .first()
        )
        assert row is not None
        assert row.target_device_id == device_id
    finally:
        db.close()


def test_push_token_app_activity_and_usage_dashboard(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "activity-target@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Activity Target",
        },
    )
    assert reg.status_code == 201
    user_id = reg.json()["user_id"]
    user_headers = _auth_header(reg.json()["access_token"])

    fingerprint = "activity-device-fingerprint-0001"
    ping = client.post(
        "/api/v1/guard/location",
        headers=user_headers,
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.75,
            "longitude": 90.39,
            "source": "routine",
        },
    )
    assert ping.status_code == 200
    device_id = ping.json()["device_id"]

    token_reg = client.post(
        "/api/v1/guard/push-token",
        headers=user_headers,
        json={"device_fingerprint": fingerprint, "fcm_token": "f" * 64},
    )
    assert token_reg.status_code == 200, token_reg.text

    devices = client.get("/api/v1/admin/guard/devices", headers=admin_headers)
    assert devices.status_code == 200
    device = next(item for item in devices.json() if item["id"] == device_id)
    assert device["push_ready"] is True

    activity = client.post(
        "/api/v1/app/activity",
        headers=user_headers,
        json={
            "device_fingerprint": fingerprint,
            "events": [
                {
                    "client_event_id": "activity-ev-0001",
                    "event_type": "app_open",
                    "screen": "home",
                },
                {
                    "client_event_id": "activity-ev-0002",
                    "event_type": "screen_view",
                    "screen": "guard",
                },
                {
                    "client_event_id": "activity-ev-0003",
                    "event_type": "feature_used",
                    "screen": "ai_chat",
                },
                {
                    "client_event_id": "activity-ev-0004",
                    "event_type": "session_end",
                    "duration_seconds": 120,
                },
                {
                    "client_event_id": "activity-ev-0005",
                    "event_type": "not_a_real_event",
                },
            ],
        },
    )
    assert activity.status_code == 200, activity.text
    assert activity.json() == {"accepted": 4, "duplicates": 0, "rejected": 1}

    duplicate = client.post(
        "/api/v1/app/activity",
        headers=user_headers,
        json={
            "events": [
                {
                    "client_event_id": "activity-ev-0001",
                    "event_type": "app_open",
                    "screen": "home",
                }
            ]
        },
    )
    assert duplicate.status_code == 200
    assert duplicate.json()["duplicates"] == 1

    overview = client.get("/api/v1/admin/usage/overview?days=7", headers=admin_headers)
    assert overview.status_code == 200, overview.text
    data = overview.json()
    assert data["sessions"] >= 1
    assert data["active_users"] >= 1
    assert any(item["screen"] == "guard" for item in data["top_screens"])
    assert any(item["feature"] == "ai_chat" for item in data["top_features"])
    assert data["push_ready_devices"] >= 1

    per_user = client.get(
        f"/api/v1/admin/users/{user_id}/usage?days=7",
        headers=admin_headers,
    )
    assert per_user.status_code == 200, per_user.text
    assert per_user.json()["sessions"] >= 1
    assert per_user.json()["event_counts"]["app_open"] == 1
    assert per_user.json()["devices"][0]["push_ready"] is True

    push_send = client.post(
        "/api/v1/admin/notifications/send",
        headers=admin_headers,
        json={
            "target_type": "device",
            "target_id": device_id,
            "title": "Push ready",
            "body": "This device has a token but FCM is not configured in tests.",
        },
    )
    assert push_send.status_code == 201
    assert push_send.json()["recipients"] == 1
    assert push_send.json()["push"]["skipped"] >= 1


def test_extended_guard_remote_commands_and_permissions(client: TestClient):
    admin_login = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@guardianai.app", "password": "GuardianAdmin!2026"},
    )
    assert admin_login.status_code == 200
    admin_headers = _auth_header(admin_login.json()["access_token"])

    reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "remote-command-owner@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Remote Command Owner",
        },
    )
    assert reg.status_code == 201
    user_headers = _auth_header(reg.json()["access_token"])

    reviewer_reg = client.post(
        "/api/v1/auth/register",
        json={
            "email": "remote-command-reviewer@example.com",
            "password": "StrongPassword!2026",
            "full_name": "Remote Command Reviewer",
        },
    )
    assert reviewer_reg.status_code == 201
    reviewer_id = reviewer_reg.json()["user_id"]
    reviewer_headers = _auth_header(reviewer_reg.json()["access_token"])
    role_update = client.patch(
        f"/api/v1/admin/users/{reviewer_id}/role",
        headers=admin_headers,
        json={"role": "reviewer"},
    )
    assert role_update.status_code == 200

    fingerprint = "remote-command-device-0001"
    ping = client.post(
        "/api/v1/guard/location",
        headers=user_headers,
        json={
            "device_fingerprint": fingerprint,
            "latitude": 23.81,
            "longitude": 90.41,
            "source": "routine",
        },
    )
    assert ping.status_code == 200
    device_id = ping.json()["device_id"]

    reviewer_sync = client.post(
        "/api/v1/admin/guard/commands",
        headers=reviewer_headers,
        json={
            "device_id": device_id,
            "command": "sync_now",
            "reason": "Reviewer requested a fresh telemetry sync",
        },
    )
    assert reviewer_sync.status_code == 201, reviewer_sync.text

    reviewer_lockdown = client.post(
        "/api/v1/admin/guard/commands",
        headers=reviewer_headers,
        json={
            "device_id": device_id,
            "command": "engage_lockdown",
            "reason": "Reviewer should not be allowed to lock a device",
        },
    )
    assert reviewer_lockdown.status_code == 403

    for command in ("engage_lockdown", "end_lockdown", "stop_siren"):
        response = client.post(
            "/api/v1/admin/guard/commands",
            headers=admin_headers,
            json={
                "device_id": device_id,
                "command": command,
                "reason": f"Admin remote control test: {command}",
            },
        )
        assert response.status_code == 201, response.text

    pending = client.get(
        f"/api/v1/guard/commands/pending?device_fingerprint={fingerprint}",
        headers=user_headers,
    )
    assert pending.status_code == 200
    queued = pending.json()["commands"]
    assert {item["command"] for item in queued} >= {
        "sync_now",
        "engage_lockdown",
        "end_lockdown",
        "stop_siren",
    }

    for item in queued:
        ack = client.post(
            f"/api/v1/guard/commands/{item['id']}/ack",
            headers=user_headers,
            json={
                "device_fingerprint": fingerprint,
                "status": "acknowledged",
                "result": "test ack",
            },
        )
        assert ack.status_code == 200, ack.text

    listed = client.get("/api/v1/admin/guard/commands?limit=20", headers=admin_headers)
    assert listed.status_code == 200
    commands = listed.json()
    assert any(item["command"] == "engage_lockdown" for item in commands)
    assert any(item["command"] == "stop_siren" for item in commands)
