from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from xml.sax.saxutils import escape

import httpx
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import decrypt_sensitive
from app.models.entities import (
    EmergencyContactAlert,
    Incident,
    ReportDraft,
    TrustedContact,
    User,
)
from app.services.audit import record_audit
from app.services.case_file import build_structured_payload, latest_case_file
from app.services.case_file_pdf import render_case_file_pdf

logger = logging.getLogger(__name__)

DRAFT_PREFIX = "DRAFT ONLY - NOT AN OFFICIAL GENERAL DIARY"
MOCK_PROVIDER = "mock"
TEXTBEE_PROVIDER = "textbee"
TWILIO_PROVIDER = "twilio"
VALID_PROVIDERS = {MOCK_PROVIDER, TEXTBEE_PROVIDER, TWILIO_PROVIDER}


class EmergencyContactError(RuntimeError):
    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code
        self.detail = detail


@dataclass
class ProviderResult:
    sid: Optional[str] = None
    error_code: Optional[str] = None
    error_detail: Optional[str] = None
    # True when the channel itself is unsupported (e.g. SMS-only provider),
    # so the missing voice call must not be surfaced as an escalation error.
    error_ignored: bool = False

    @property
    def ok(self) -> bool:
        return self.error_code is None


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def normalize_phone(value: str) -> str:
    raw = (value or "").strip()
    if raw.startswith("+"):
        digits = re.sub(r"\D", "", raw)
        if digits.startswith("880") and len(digits) == 13:
            return "+" + digits
        if 8 <= len(digits) <= 15:
            return "+" + digits
        raise EmergencyContactError("invalid_phone", "Phone number is not valid E.164.")
    digits = re.sub(r"\D", "", raw)
    if len(digits) == 11 and digits.startswith("0"):
        return "+880" + digits[1:]
    if len(digits) == 10 and digits.startswith("1"):
        return "+880" + digits
    if len(digits) == 13 and digits.startswith("880"):
        return "+" + digits
    if 8 <= len(digits) <= 15:
        return "+" + digits
    raise EmergencyContactError(
        "invalid_phone", "Use a Bangladesh number like 01712345678 or full E.164."
    )


def mask_phone(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    if len(digits) < 4:
        return "****"
    return f"{'*' * (len(digits) - 4)}{digits[-4:]}"


def primary_contact(db: Session, user_id: str) -> Optional[TrustedContact]:
    return (
        db.query(TrustedContact)
        .filter(
            TrustedContact.user_id == user_id,
            TrustedContact.is_primary_emergency.is_(True),
            TrustedContact.emergency_consent.is_(True),
        )
        .order_by(TrustedContact.updated_at.desc())
        .first()
    )


def contact_by_client_id(
    db: Session, user_id: str, client_contact_id: str
) -> Optional[TrustedContact]:
    return (
        db.query(TrustedContact)
        .filter(
            TrustedContact.user_id == user_id,
            TrustedContact.client_contact_id == client_contact_id,
        )
        .first()
    )


def contact_phone(contact: TrustedContact) -> Optional[str]:
    value = decrypt_sensitive(contact.phone_encrypted)
    if not value:
        return None
    try:
        return normalize_phone(value)
    except EmergencyContactError:
        return None


def _provider_name() -> str:
    provider = get_settings().emergency_provider.strip().lower()
    return provider if provider in VALID_PROVIDERS else TEXTBEE_PROVIDER


def provider_status() -> dict[str, Any]:
    settings = get_settings()
    provider = _provider_name()
    if provider == MOCK_PROVIDER:
        return {
            "provider": MOCK_PROVIDER,
            "configured": True,
            "live": False,
            "detail": "Mock escalation; calls and SMS are not sent.",
        }
    if provider == TEXTBEE_PROVIDER:
        configured = bool(settings.textbee_api_key)
        return {
            "provider": TEXTBEE_PROVIDER,
            "configured": configured,
            "live": True,
            "account_configured": configured,
            "voice_sender_configured": False,
            "sms_sender_configured": configured,
            "detail": "Live TextBee SMS through your Android gateway; no voice call is placed.",
        }
    configured = bool(settings.twilio_account_sid and settings.twilio_auth_token)
    voice_ready = bool(settings.twilio_voice_from)
    sms_ready = bool(settings.twilio_messaging_service_sid or settings.twilio_sms_from)
    return {
        "provider": TWILIO_PROVIDER,
        "configured": configured and voice_ready and sms_ready,
        "live": True,
        "account_configured": configured,
        "voice_sender_configured": voice_ready,
        "sms_sender_configured": sms_ready,
        "detail": "Live Twilio; Bangladesh SMS sender-ID registration is required.",
    }


def _link_base_url() -> str:
    settings = get_settings()
    base = (settings.public_base_url or "").strip().rstrip("/")
    if base:
        return base
    if _provider_name() == MOCK_PROVIDER:
        return "http://127.0.0.1:8000"
    raise EmergencyContactError(
        "public_base_url_missing",
        "PUBLIC_BASE_URL must be set before live emergency links can be sent.",
    )


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _new_token() -> tuple[str, str]:
    token = secrets.token_urlsafe(24)
    return token, _hash_token(token)


def _phone_last4(phone: str) -> str:
    digits = re.sub(r"\D", "", phone)
    return digits[-4:] if len(digits) >= 4 else "****"


def _voice_twiml(contact: TrustedContact, incident: Incident) -> str:
    if contact.preferred_language == "bn":
        first = (
            "হ্যালো। এটি গার্ডিয়ান এআই-এর স্বয়ংক্রিয় কল। "
            "আপনাকে জরুরি যোগাযোগ হিসেবে নির্বাচন করা হয়েছে। "
            f"ঘটনার রেফারেন্স {incident.id[:8]}। "
            "একটি খসড়া কেস ফাইল এসএমএসে পাঠানো হয়েছে। "
            "এটি সরকারি জিডি নয়। প্রয়োজনে ৯৯৯ অথবা নিকটতম থানায় যোগাযোগ করুন।"
        )
    else:
        first = (
            "Hello. This is an automated Guardian AI call. "
            "You are listed as an emergency contact. "
            f"Incident reference {incident.id[:8]}. "
            "A draft case file has been sent by SMS. "
            "This is not an official General Diary. "
            "Call 999 or the nearest Thana if urgent help is needed."
        )
    text = escape(first)
    settings = get_settings()
    return (
        "<Response><Say language=\""
        + escape(settings.emergency_voice_language)
        + "\" voice=\""
        + escape(settings.emergency_voice_name)
        + "\">"
        + text
        + "</Say></Response>"
    )


def _sms_body(contact: TrustedContact, incident: Incident, link: str) -> str:
    if contact.preferred_language == "bn":
        return (
            f"গার্ডিয়ান এআই: জরুরি খসড়া কেস ফাইল (ঘটনা {incident.id[:8]}). "
            "এটি সরকারি জিডি নয়। দেখুন: "
            f"{link} . প্রয়োজনে ৯৯৯ বা নিকটতম থানায় যোগাযোগ করুন।"
        )
    return (
        f"Guardian AI: emergency draft case file (incident {incident.id[:8]}). "
        f"This is not an official GD. View: {link} . "
        "Call 999 or the nearest Thana if urgent."
    )


class MockEmergencyProvider:
    name = MOCK_PROVIDER

    async def call(self, contact: TrustedContact, incident: Incident, phone: str) -> ProviderResult:
        return ProviderResult(sid=f"MOCKCALL{secrets.token_hex(6).upper()}")

    async def sms(
        self, contact: TrustedContact, incident: Incident, phone: str, body: str
    ) -> ProviderResult:
        return ProviderResult(sid=f"MOCKSMS{secrets.token_hex(6).upper()}")


class TextBeeEmergencyProvider:
    name = TEXTBEE_PROVIDER

    async def call(
        self, contact: TrustedContact, incident: Incident, phone: str
    ) -> ProviderResult:
        return ProviderResult(
            error_code="textbee_voice_unsupported",
            error_detail="TextBee is SMS-only; no voice call was placed.",
            error_ignored=True,
        )

    async def sms(
        self, contact: TrustedContact, incident: Incident, phone: str, body: str
    ) -> ProviderResult:
        settings = get_settings()
        if not settings.textbee_api_key:
            return ProviderResult(
                error_code="textbee_not_configured",
                error_detail="TEXTBEE_API_KEY is not configured.",
            )
        url = settings.textbee_base_url.rstrip("/") + "/api/v1/gateway/send-sms"
        payload: dict[str, Any] = {"recipients": [phone], "message": body}
        if settings.textbee_device_id:
            payload["deviceId"] = settings.textbee_device_id
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                response = await client.post(
                    url,
                    json=payload,
                    headers={"x-api-key": settings.textbee_api_key},
                )
        except httpx.HTTPError as exc:
            return ProviderResult(
                error_code="textbee_network_error",
                error_detail=f"TextBee request failed: {type(exc).__name__}",
            )
        if response.status_code >= 400:
            code = "textbee_http_error"
            detail = f"TextBee returned HTTP {response.status_code}."
            try:
                error_payload = response.json()
                if isinstance(error_payload, dict):
                    code = str(
                        error_payload.get("code")
                        or error_payload.get("error")
                        or code
                    )
                    detail = str(error_payload.get("message") or detail)[:500]
            except ValueError:
                detail = response.text[:300] or detail
            return ProviderResult(error_code=code, error_detail=detail)
        try:
            payload = response.json()
        except ValueError:
            return ProviderResult(error_code="textbee_invalid_response")
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, dict):
            return ProviderResult(error_code="textbee_invalid_response")
        if data.get("success") is False:
            return ProviderResult(
                error_code="textbee_send_rejected",
                error_detail=str(
                    data.get("message") or "TextBee rejected the SMS send."
                )[:500],
            )
        sid = data.get("smsBatchId") or data.get("messageId") or data.get("_id")
        return ProviderResult(sid=str(sid) if sid else None)


class TwilioEmergencyProvider:
    name = TWILIO_PROVIDER

    async def _post(self, path: str, data: dict[str, str]) -> ProviderResult:
        settings = get_settings()
        if not settings.twilio_account_sid or not settings.twilio_auth_token:
            return ProviderResult(
                error_code="twilio_not_configured",
                error_detail="Twilio account credentials are not configured.",
            )
        url = (
            "https://api.twilio.com/2010-04-01/Accounts/"
            f"{settings.twilio_account_sid}/{path}"
        )
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                response = await client.post(
                    url,
                    data=data,
                    auth=(settings.twilio_account_sid, settings.twilio_auth_token),
                )
        except httpx.HTTPError as exc:
            return ProviderResult(
                error_code="twilio_network_error",
                error_detail=f"Twilio request failed: {type(exc).__name__}",
            )
        if response.status_code >= 400:
            code = "twilio_http_error"
            detail = f"Twilio returned HTTP {response.status_code}."
            try:
                payload = response.json()
                if isinstance(payload, dict):
                    code = str(payload.get("code") or code)
                    detail = str(payload.get("message") or detail)[:500]
            except ValueError:
                detail = response.text[:300] or detail
            return ProviderResult(error_code=code, error_detail=detail)
        try:
            payload = response.json()
            return ProviderResult(sid=payload.get("sid"))
        except ValueError:
            return ProviderResult(error_code="twilio_invalid_response")

    def _status_callback(self) -> Optional[str]:
        settings = get_settings()
        base = (settings.public_base_url or "").strip().rstrip("/")
        return f"{base}/api/v1/public/twilio/status" if base else None

    async def call(self, contact: TrustedContact, incident: Incident, phone: str) -> ProviderResult:
        settings = get_settings()
        if not settings.twilio_voice_from:
            return ProviderResult(
                error_code="twilio_voice_sender_missing",
                error_detail="TWILIO_VOICE_FROM is not configured.",
            )
        data = {
            "To": phone,
            "From": settings.twilio_voice_from,
            "Twiml": _voice_twiml(contact, incident),
        }
        callback = self._status_callback()
        if callback:
            data["StatusCallback"] = callback
        return await self._post("Calls.json", data)

    async def sms(
        self, contact: TrustedContact, incident: Incident, phone: str, body: str
    ) -> ProviderResult:
        settings = get_settings()
        data = {"To": phone, "Body": body}
        if settings.twilio_messaging_service_sid:
            data["MessagingServiceSid"] = settings.twilio_messaging_service_sid
        elif settings.twilio_sms_from:
            data["From"] = settings.twilio_sms_from
        else:
            return ProviderResult(
                error_code="twilio_sms_sender_missing",
                error_detail="Set TWILIO_MESSAGING_SERVICE_SID or TWILIO_SMS_FROM.",
            )
        callback = self._status_callback()
        if callback:
            data["StatusCallback"] = callback
        return await self._post("Messages.json", data)


def _provider():
    name = _provider_name()
    if name == MOCK_PROVIDER:
        return MockEmergencyProvider()
    if name == TEXTBEE_PROVIDER:
        return TextBeeEmergencyProvider()
    return TwilioEmergencyProvider()


def _alert_payload(alert: EmergencyContactAlert) -> dict[str, Any]:
    return {
        "id": alert.id,
        "incident_id": alert.incident_id,
        "contact_id": alert.contact_id,
        "status": alert.status,
        "provider": alert.provider,
        "to_masked": alert.to_masked,
        "voice_call_sid": alert.voice_call_sid,
        "sms_message_sid": alert.sms_message_sid,
        "link_expires_at": alert.link_expires_at,
        "download_count": alert.download_count,
        "last_downloaded_at": alert.last_downloaded_at,
        "error_code": alert.error_code,
        "error_detail": alert.error_detail,
        "triggered_by_role": alert.triggered_by_role,
        "created_at": alert.created_at,
        "updated_at": alert.updated_at,
    }


def alert_for_incident(
    db: Session, incident_id: str, contact_id: Optional[str] = None
) -> Optional[EmergencyContactAlert]:
    query = db.query(EmergencyContactAlert).filter(
        EmergencyContactAlert.incident_id == incident_id
    )
    if contact_id:
        query = query.filter(EmergencyContactAlert.contact_id == contact_id)
    return query.order_by(EmergencyContactAlert.created_at.desc()).first()


def contact_summary(
    db: Session, contact: TrustedContact, incident_id: Optional[str] = None
) -> dict[str, Any]:
    alert = alert_for_incident(db, incident_id, contact.id) if incident_id else None
    return {
        "id": contact.id,
        "name": contact.name,
        "relationship_label": contact.relationship_label,
        "phone_masked": contact.phone_masked,
        "preferred_language": contact.preferred_language,
        "emergency_consent": contact.emergency_consent,
        "is_primary_emergency": contact.is_primary_emergency,
        "alert": _alert_payload(alert) if alert else None,
    }


def incident_contact_summary(db: Session, incident: Incident) -> Optional[dict[str, Any]]:
    contact = primary_contact(db, incident.user_id)
    if contact is None:
        return None
    return contact_summary(db, contact, incident.id)


def _ensure_alert(
    db: Session,
    incident: Incident,
    contact: TrustedContact,
    draft: ReportDraft,
    now: datetime,
    triggered_by_role: str,
) -> tuple[EmergencyContactAlert, Optional[str]]:
    existing = alert_for_incident(db, incident.id, contact.id)
    if existing is not None:
        return existing, None
    token, token_hash = _new_token()
    settings = get_settings()
    expires = now + timedelta(hours=max(1, min(settings.emergency_link_ttl_hours, 168)))
    alert = EmergencyContactAlert(
        incident_id=incident.id,
        contact_id=contact.id,
        user_id=incident.user_id,
        report_draft_id=draft.id,
        status="pending",
        provider=_provider_name(),
        to_masked=contact.phone_masked,
        link_token_hash=token_hash,
        link_expires_at=expires,
        triggered_by_role=triggered_by_role,
    )
    db.add(alert)
    try:
        db.commit()
        db.refresh(alert)
        return alert, token
    except IntegrityError:
        db.rollback()
        existing = alert_for_incident(db, incident.id, contact.id)
        if existing is None:
            raise
        return existing, None


async def dispatch_emergency_contact(
    db: Session,
    incident: Incident,
    contact: TrustedContact,
    draft: ReportDraft,
    *,
    triggered_by_role: str = "autopilot",
    now: Optional[datetime] = None,
) -> Optional[EmergencyContactAlert]:
    now = now or _utcnow()
    if not contact.emergency_consent or not contact.is_primary_emergency:
        return None
    phone = contact_phone(contact)
    if phone is None:
        _record_failure_without_alert(db, incident, contact, "invalid_phone")
        return None
    try:
        base = _link_base_url()
    except EmergencyContactError as exc:
        _record_failure_without_alert(db, incident, contact, exc.code, exc.detail)
        return None
    alert, raw_token = _ensure_alert(db, incident, contact, draft, now, triggered_by_role)
    if raw_token is None:
        return alert
    link = f"{base}/api/v1/e/{raw_token}"
    provider = _provider()
    alert.status = "calling"
    db.commit()

    call_result = await provider.call(contact, incident, phone)
    alert.voice_call_sid = call_result.sid
    if not call_result.ok:
        if not call_result.error_ignored:
            alert.error_code = call_result.error_code
            alert.error_detail = call_result.error_detail
        alert.status = "call_failed"
    else:
        alert.status = "draft_ready"
    db.commit()

    sms_result = await provider.sms(
        contact, incident, phone, _sms_body(contact, incident, link)
    )
    alert.sms_message_sid = sms_result.sid
    if not sms_result.ok:
        alert.error_code = sms_result.error_code
        alert.error_detail = sms_result.error_detail
        alert.status = "sms_failed" if call_result.ok else "failed"
    elif call_result.ok:
        alert.status = "ready"
    else:
        alert.status = "sms_sent"
    alert.updated_at = _utcnow()
    record_audit(
        db,
        actor_user_id=None,
        actor_role=triggered_by_role,
        action="emergency_contact.escalation_attempted",
        resource_type="emergency_contact_alert",
        resource_id=alert.id,
        details={
            "incident_id": incident.id,
            "contact_id": contact.id,
            "provider": alert.provider,
            "status": alert.status,
            "voice_ok": call_result.ok,
            "sms_ok": sms_result.ok,
            "to_masked": alert.to_masked,
        },
    )
    db.commit()
    db.refresh(alert)
    return alert


def _record_failure_without_alert(
    db: Session,
    incident: Incident,
    contact: TrustedContact,
    code: str,
    detail: str = "",
) -> None:
    record_audit(
        db,
        actor_user_id=None,
        actor_role="autopilot",
        action="emergency_contact.escalation_skipped",
        resource_type="trusted_contact",
        resource_id=contact.id,
        details={
            "incident_id": incident.id,
            "error_code": code,
            "detail": detail[:300],
        },
    )
    db.commit()


def token_alert(db: Session, token: str) -> Optional[EmergencyContactAlert]:
    if not token or len(token) > 128:
        return None
    return (
        db.query(EmergencyContactAlert)
        .filter(EmergencyContactAlert.link_token_hash == _hash_token(token))
        .first()
    )


def render_pdf_for_token(
    db: Session, token: str
) -> tuple[bytes, EmergencyContactAlert, str]:
    alert = token_alert(db, token)
    if alert is None:
        raise EmergencyContactError("not_found", "Emergency link not found.")
    now = _utcnow()
    expires = alert.link_expires_at
    if expires is not None and expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires is None or expires <= now:
        alert.status = "expired"
        db.commit()
        raise EmergencyContactError("expired", "Emergency link has expired.")
    draft = db.get(ReportDraft, alert.report_draft_id) if alert.report_draft_id else None
    if draft is None:
        draft = latest_case_file(db, alert.incident_id)
    incident = db.get(Incident, alert.incident_id)
    contact = db.get(TrustedContact, alert.contact_id)
    if draft is None or incident is None or contact is None:
        raise EmergencyContactError("missing_context", "Emergency case file is incomplete.")
    payload = build_structured_payload(db, incident)
    from app.services.case_file import decrypt_incident_coordinates

    location = decrypt_incident_coordinates(incident)
    pdf = render_case_file_pdf(draft, incident, contact, payload, location)
    alert.download_count = int(alert.download_count or 0) + 1
    alert.last_downloaded_at = now
    if alert.status in {"pending", "draft_ready", "calling"}:
        alert.status = "ready"
    record_audit(
        db,
        actor_user_id=None,
        actor_role="public_link",
        action="emergency_contact.pdf_downloaded",
        resource_type="emergency_contact_alert",
        resource_id=alert.id,
        details={"incident_id": alert.incident_id, "download_count": alert.download_count},
    )
    db.commit()
    filename = f"guardian-draft-{incident.id[:8]}.pdf"
    return pdf, alert, filename


def twilio_signature_valid(url: str, params: dict[str, str], signature: str) -> bool:
    settings = get_settings()
    if not settings.twilio_validate_signature:
        return True
    if not settings.twilio_auth_token:
        return False
    payload = url + "".join(f"{key}{params[key]}" for key in sorted(params))
    digest = hmac.new(
        settings.twilio_auth_token.encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha1,
    ).digest()
    expected = base64.b64encode(digest).decode("ascii")
    return hmac.compare_digest(expected, signature or "")


def update_alert_from_twilio(
    db: Session,
    *,
    call_sid: Optional[str],
    message_sid: Optional[str],
    call_status: Optional[str],
    message_status: Optional[str],
) -> Optional[EmergencyContactAlert]:
    alert = None
    if call_sid:
        alert = (
            db.query(EmergencyContactAlert)
            .filter(EmergencyContactAlert.voice_call_sid == call_sid)
            .first()
        )
    if alert is None and message_sid:
        alert = (
            db.query(EmergencyContactAlert)
            .filter(EmergencyContactAlert.sms_message_sid == message_sid)
            .first()
        )
    if alert is None:
        return None
    if call_status in {"failed", "busy", "no-answer", "canceled"}:
        alert.error_code = f"voice_{call_status}"
        alert.status = "call_failed" if alert.status != "ready" else "sms_sent"
    if message_status in {"failed", "undelivered"}:
        alert.error_code = f"sms_{message_status}"
        alert.status = "sms_failed"
    elif message_status in {"delivered", "sent"} and alert.status != "failed":
        alert.status = "ready" if alert.voice_call_sid else "sms_sent"
    alert.updated_at = _utcnow()
    db.commit()
    db.refresh(alert)
    return alert


def reveal_phone(
    db: Session,
    contact: TrustedContact,
    admin: User,
    incident_id: Optional[str],
    alert: Optional[EmergencyContactAlert] = None,
    *,
    device_id: Optional[str] = None,
) -> str:
    phone = contact_phone(contact)
    if not phone:
        raise EmergencyContactError("invalid_phone", "Emergency contact phone is invalid.")
    details: dict[str, Any] = {"contact_id": contact.id}
    if incident_id:
        details["incident_id"] = incident_id
    if device_id:
        details["device_id"] = device_id
    record_audit(
        db,
        actor_user_id=admin.id,
        actor_role=admin.role,
        action="admin.emergency_contact_revealed",
        resource_type="emergency_contact_alert" if alert else "trusted_contact",
        resource_id=alert.id if alert else contact.id,
        details=details,
    )
    db.commit()
    return phone
