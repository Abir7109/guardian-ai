"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Clock3,
  MapPin,
  Phone,
  RefreshCw,
  ShieldAlert,
  Siren,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import type {
  AdminGuardDevice,
  EmergencyBriefResponse,
  EmergencyContactCallIntentResponse,
  LiveMapEmergency,
} from "@/lib/api";
import { buildDemoEmergencyBrief } from "@/lib/demoFixtures";

type GuardAlert = LiveMapEmergency & {
  alert_key: string;
  kind: "incident" | "lockdown";
  device?: AdminGuardDevice;
};

type Props = {
  emergencies: LiveMapEmergency[];
  devices?: AdminGuardDevice[];
  token: string;
  isAdmin: boolean;
  onOpenLiveMap: () => void;
  onOpenIncident: (incidentId: string) => void;
};

function pretty(value?: string) {
  if (!value) return "Unknown";
  return value.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function ageLabel(seconds?: number) {
  if (seconds == null) return "no data";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ago`;
}

function safeSourceUrl(url?: string) {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

function timeAgo(iso?: string) {
  if (!iso) return "just now";
  const value = new Date(iso).getTime();
  if (Number.isNaN(value)) return "just now";
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export default function EmergencyMode({
  emergencies,
  devices,
  token,
  isAdmin,
  onOpenLiveMap,
  onOpenIncident,
}: Props) {
  const [active, setActive] = useState<GuardAlert | null>(null);
  const [brief, setBrief] = useState<EmergencyBriefResponse | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [briefError, setBriefError] = useState("");
  const [briefFixture, setBriefFixture] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [contactReveal, setContactReveal] =
    useState<EmergencyContactCallIntentResponse | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState("");
  const seen = useRef<Set<string>>(new Set());

  const alerts = React.useMemo<GuardAlert[]>(() => {
    const deviceById = new Map((devices ?? []).map((device) => [device.id, device]));
    const incidentDeviceIds = new Set(emergencies.map((emergency) => emergency.device_id));
    const items: GuardAlert[] = emergencies.map((emergency) => {
      const device = deviceById.get(emergency.device_id);
      return {
        ...emergency,
        alert_key: `incident:${emergency.incident_id}`,
        kind: "incident",
        device,
        device_label: emergency.device_label || device?.label,
        latitude: emergency.latitude ?? device?.last_latitude,
        longitude: emergency.longitude ?? device?.last_longitude,
        emergency_contact: emergency.emergency_contact ?? device?.emergency_contact,
      };
    });

    for (const device of devices ?? []) {
      if (!device.lockdown_active || incidentDeviceIds.has(device.id)) continue;
      items.push({
        alert_key: `lockdown:${device.id}`,
        kind: "lockdown",
        incident_id: "",
        device_id: device.id,
        device_label: device.label,
        title: "Lockdown engaged",
        category: "lockdown",
        status: "lockdown_active",
        severity: "critical",
        source: "lockdown",
        note: "Guard lockdown is active. Verify the device, owner, and last known location.",
        latitude: device.last_latitude,
        longitude: device.last_longitude,
        occurred_at:
          device.last_heartbeat_at || device.last_seen_at || new Date().toISOString(),
        case_file_status: "",
        emergency_contact: device.emergency_contact,
        device,
      });
    }

    return items.sort(
      (left, right) =>
        new Date(right.occurred_at).getTime() - new Date(left.occurred_at).getTime()
    );
  }, [emergencies, devices]);

  const loadBrief = useCallback(
    async (emergency: LiveMapEmergency) => {
      if (!token || !emergency.incident_id) {
        setBrief(null);
        return;
      }
      setBriefLoading(true);
      setBriefError("");
      try {
        const res = await apiFetch<EmergencyBriefResponse>(
          `/admin/ai/emergency-brief?incident_id=${encodeURIComponent(emergency.incident_id)}`,
          {},
          token
        );
        setBrief(res);
        setBriefFixture(false);
      } catch (err) {
        setBrief(buildDemoEmergencyBrief(emergency));
        setBriefFixture(true);
        setBriefError(
          err instanceof Error
            ? `${err.message} — showing the saved demo brief.`
            : "Sentinel brief unavailable — showing the saved demo brief."
        );
      } finally {
        setBriefLoading(false);
      }
    },
    [token]
  );

  const handleContactReveal = useCallback(async () => {
    if (!active || !active.incident_id || !isAdmin) return;
    setContactBusy(true);
    setContactError("");
    try {
      const res = await apiFetch<EmergencyContactCallIntentResponse>(
        `/admin/incidents/${encodeURIComponent(active.incident_id)}/emergency-contact/call-intent`,
        { method: "POST" },
        token
      );
      setContactReveal(res);
      void loadBrief(active);
    } catch (err) {
      setContactError(
        err instanceof Error ? err.message : "Could not reveal the emergency contact."
      );
    } finally {
      setContactBusy(false);
    }
  }, [active, isAdmin, token, loadBrief]);

  useEffect(() => {
    setBrief(null);
    setBriefError("");
    setBriefFixture(false);
    setShowWhy(false);
    setContactReveal(null);
    setContactError("");
    if (active) {
      void loadBrief(active);
    }
  }, [active, loadBrief]);

  useEffect(() => {
    const alertKeys = new Set(alerts.map((alert) => alert.alert_key));
    for (const key of Array.from(seen.current)) {
      if (!alertKeys.has(key)) seen.current.delete(key);
    }
    if (alerts.length === 0) {
      setActive(null);
      return;
    }
    const unseen = alerts.find((alert) => !seen.current.has(alert.alert_key));
    if (unseen) {
      seen.current.add(unseen.alert_key);
      setActive(unseen);
    }
  }, [alerts]);

  useEffect(() => {
    if (!active) return;
    const current = alerts.find((alert) => alert.alert_key === active.alert_key) ?? null;
    if (!current) {
      setActive(null);
    } else if (current !== active) {
      setActive(current);
    }
  }, [active, alerts]);

  if (alerts.length === 0) return null;

  const primary = alerts[0];
  const extra = alerts.length - 1;
  const activeDevice = active?.device;
  const briefContact =
    active && brief && brief.incident_id === active.incident_id
      ? brief.emergency_contact
      : null;
  const contact = briefContact ?? active?.emergency_contact ?? null;
  const mapUrl =
    active?.latitude != null && active?.longitude != null
      ? `https://www.google.com/maps/search/?api=1&query=${active.latitude},${active.longitude}`
      : undefined;
  const contactAlert = contact?.alert ?? null;
  const contactAlertTone =
    contactAlert?.status === "failed"
      ? "bg-[#B94444]/12 text-[#8C2F2F]"
      : contactAlert?.status === "sent" || contactAlert?.status === "delivered"
        ? "bg-[#5F7562]/15 text-[#4E6351]"
        : "bg-[#B58234]/15 text-[#7A5A20]";

  return (
    <>
      <div className="pointer-events-none fixed inset-0 z-[60] emergency-frame" aria-hidden="true" />

      <div
        className="emergency-flash fixed inset-x-0 bottom-0 z-[1050] border-t border-red-300/50 px-4 py-3 text-red-50 shadow-[0_-20px_60px_-20px_rgba(239,68,68,0.8)]"
        role="alert"
        aria-live="assertive"
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="relative flex h-3 w-3 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-200 opacity-80" />
              <span className="relative inline-flex h-3 w-3 rounded-full bg-white" />
            </span>
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-[#7A2727]">
                <Siren className="h-3.5 w-3.5" />{" "}
                {primary.kind === "lockdown" ? "Lockdown active" : "Emergency mode"}
              </p>
              <p className="truncate text-sm font-semibold">
                {primary.device_label || "Guard device"} — {primary.title}
                {extra > 0 ? ` (+${extra} more active)` : ""}
              </p>
              <p className="truncate text-[11px] text-[#7A2727]/80">
                {pretty(primary.category)} • {primary.note || "Live guard trigger"} •{" "}
                {timeAgo(primary.occurred_at)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={onOpenLiveMap}
              className="rounded-lg border border-red-200/40 bg-red-950/40 px-3 py-1.5 text-xs font-semibold text-red-50 hover:bg-[#FDF3F3]/75"
            >
              <MapPin className="mr-1 inline h-3.5 w-3.5" /> Live map
            </button>
            {primary.incident_id ? (
              <button
                onClick={() => onOpenIncident(primary.incident_id)}
                className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-bold text-red-950 hover:bg-white"
              >
                <ShieldAlert className="mr-1 inline h-3.5 w-3.5" /> Review emergency
              </button>
            ) : (
              <button
                onClick={() => setActive(primary)}
                className="rounded-lg bg-red-50 px-3 py-1.5 text-xs font-bold text-red-950 hover:bg-white"
              >
                <ShieldAlert className="mr-1 inline h-3.5 w-3.5" /> Open alert
              </button>
            )}
          </div>
        </div>
      </div>

      {active && (
        <div className="fixed inset-0 z-[1100] grid place-items-center bg-[#1F2421]/20 p-4 backdrop-blur-md">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Active emergency"
            className="emergency-frame max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-red-400/50 bg-[#FBF1F1]/92 backdrop-blur-2xl shadow-[0_40px_120px_-20px_rgba(239,68,68,0.55)]"
          >
            <div className="emergency-flash flex items-center justify-between gap-3 px-5 py-4 text-red-50">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 place-items-center rounded-xl bg-white/15">
                  {active.kind === "lockdown" ? (
                    <ShieldAlert className="h-5 w-5" />
                  ) : (
                    <Siren className="h-5 w-5" />
                  )}
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#7A2727]">
                    {active.kind === "lockdown" ? "Lockdown active" : "Live emergency"}
                  </p>
                  <p className="text-sm font-semibold">
                    {active.kind === "lockdown"
                      ? "Guard is locked down — admin decision needed"
                      : "Guardian needs an admin decision"}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setActive(null)}
                className="rounded-lg p-1.5 text-[#7A2727] hover:bg-white/10"
                aria-label="Acknowledge emergency popup"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div>
                <p className="text-lg font-bold text-[#1F2421]">{active.title}</p>
                <p className="mt-1 text-xs text-[#5F6862]">
                  {active.device_label || "Unknown device"} • {pretty(active.category)} •{" "}
                  {pretty(active.status)}
                </p>
              </div>

              {activeDevice && (
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#78817B]">
                      <UserRound className="h-3 w-3" /> Device & owner
                    </p>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        activeDevice.online
                          ? "bg-[#5F7562]/15 text-[#4E6351]"
                          : "bg-[#B94444]/12 text-[#8C2F2F]"
                      }`}
                    >
                      {activeDevice.online ? "Online" : "Offline"}
                    </span>
                  </div>
                  <dl className="mt-2 grid gap-x-4 gap-y-2 text-[11px] sm:grid-cols-2">
                    <div>
                      <dt className="text-[#78817B]">Owner</dt>
                      <dd className="font-semibold text-[#2C322E]">
                        {activeDevice.user_name || activeDevice.user_email || "Unknown owner"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Device</dt>
                      <dd className="font-semibold text-[#2C322E]">
                        {[activeDevice.brand, activeDevice.model].filter(Boolean).join(" ") ||
                          activeDevice.label}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Android / app</dt>
                      <dd className="text-[#2C322E]">
                        Android {activeDevice.android_version || "unknown"} · app{" "}
                        {activeDevice.app_version || "unknown"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Battery / network</dt>
                      <dd className="text-[#2C322E]">
                        {activeDevice.battery_percent != null
                          ? `${activeDevice.battery_percent}%`
                          : "Battery unknown"}{" "}
                        · {activeDevice.network_type || "network unknown"} · SIM{" "}
                        {activeDevice.sim_state || "unknown"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Last seen</dt>
                      <dd className="text-[#2C322E]">
                        {activeDevice.seconds_since_seen != null
                          ? ageLabel(activeDevice.seconds_since_seen)
                          : timeAgo(activeDevice.last_seen_at)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Guard state</dt>
                      <dd className="text-[#2C322E]">
                        {activeDevice.lockdown_active
                          ? "Lockdown active"
                          : activeDevice.armed
                            ? "Armed"
                            : "Disarmed"}{" "}
                        · {activeDevice.protection_service_running ? "service running" : "service stopped"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Protection</dt>
                      <dd className="text-[#2C322E]">
                        Accessibility {activeDevice.accessibility_enabled ? "on" : "off"} · admin{" "}
                        {activeDevice.device_admin ? "on" : "off"} · overlay{" "}
                        {activeDevice.overlay_enabled ? "on" : "off"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[#78817B]">Commands / push</dt>
                      <dd className="text-[#2C322E]">
                        {activeDevice.pending_commands} pending ·{" "}
                        {activeDevice.push_ready ? "push ready" : "polling only"}
                      </dd>
                    </div>
                  </dl>
                  {activeDevice.user_email && activeDevice.user_name && (
                    <p className="mt-2 truncate text-[10px] text-[#5F6862]">
                      {activeDevice.user_email}
                    </p>
                  )}
                </div>
              )}

              {active.kind === "lockdown" ? (
                <div className="rounded-xl border border-red-400/30 bg-red-500/[0.08] p-3">
                  <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#8C2F2F]">
                    <ShieldAlert className="h-3 w-3" /> Lockdown response
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#2C322E]">
                    This device is reporting an active Guard lockdown. Verify the owner and last
                    known location, contact the owner or emergency services, and only then decide
                    whether to end the lockdown.
                  </p>
                </div>
              ) : (
              <div className="rounded-xl border border-[#5F7562]/25 bg-[#5F7562]/[0.06] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#4E6351]">
                    <Sparkles className="h-3 w-3" /> Sentinel live brief
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {brief && brief.incident_id === active.incident_id && (
                      <>
                        <span className="rounded-full bg-[#B94444]/12 px-2 py-0.5 text-[10px] font-semibold text-[#7A2727]">
                          {pretty(brief.severity)}
                        </span>
                        <span className="rounded-full bg-[#5F7562]/15 px-2 py-0.5 text-[10px] font-semibold text-[#4E6351]">
                          {pretty(brief.confidence)} confidence
                        </span>
                        {briefFixture && (
                          <span className="rounded-full bg-[#B58234]/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                            Saved demo brief
                          </span>
                        )}
                        {brief.used_fallback && (
                          <span className="rounded-full bg-[#B58234]/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                            Deterministic fallback
                          </span>
                        )}
                        {brief.summary_cached && (
                          <span className="rounded-full bg-[#1F2421]/[0.06] px-2 py-0.5 text-[10px] font-semibold text-[#5F6862]">
                            Cached summary
                          </span>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void loadBrief(active)}
                      disabled={briefLoading}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#5F7562]/30 px-2 py-1 text-[10px] font-semibold text-[#3F5242] hover:bg-[#5F7562]/15 disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3 w-3 ${briefLoading ? "animate-spin" : ""}`} />
                      Refresh
                    </button>
                  </div>
                </div>

                {briefLoading && (
                  <p className="mt-2 text-xs text-[#5F6862]">
                    Building the brief from the latest Guard state...
                  </p>
                )}

                {!briefLoading && briefError && (
                  <p className="mt-2 text-xs text-amber-200">
                    Sentinel brief unavailable: {briefError}
                  </p>
                )}

                {!briefLoading && brief && brief.incident_id === active.incident_id && (
                  <div className="mt-2 space-y-3">
                    <p className="text-xs leading-relaxed text-[#2C322E]">{brief.summary}</p>

                    {brief.bullets.length > 0 && (
                      <ul className="space-y-1 text-[11px] text-[#2C322E]">
                        {brief.bullets.slice(0, 5).map((bullet, index) => (
                          <li key={`${index}-${bullet}`} className="flex gap-1.5">
                            <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-[#5F7562]" />
                            <span>{bullet}</span>
                          </li>
                        ))}
                      </ul>
                    )}

                    {brief.recommended_actions.length > 0 && (
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                          Recommended next actions
                        </p>
                        <ul className="mt-1 space-y-1">
                          {brief.recommended_actions.slice(0, 4).map((action, index) => (
                            <li
                              key={`${action.key}-${index}`}
                              className="rounded-lg border border-[#1F2421]/[0.08] bg-white/50 px-2.5 py-1.5"
                            >
                              <p className="text-[11px] font-semibold text-[#1F2421]">
                                {pretty(action.priority)} · {action.title}
                              </p>
                              <p className="mt-0.5 text-[10px] text-[#5F6862]">
                                {action.detail} Target: {action.timeframe}.
                                {action.requires_confirmation
                                  ? " Requires human confirmation."
                                  : ""}
                              </p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#5F6862]">
                      <span>Events {ageLabel(brief.data_freshness.events_age_seconds)}</span>
                      <span>Device {ageLabel(brief.data_freshness.device_seen_age_seconds)}</span>
                      <span>Location {ageLabel(brief.data_freshness.location_age_seconds)}</span>
                      <span>Case file {ageLabel(brief.data_freshness.case_file_age_seconds)}</span>
                      <span>
                        {brief.grounded
                          ? `${brief.sources.length} verified source${
                              brief.sources.length === 1 ? "" : "s"
                            }`
                          : "Context not verified"}
                      </span>
                    </div>

                    {brief.missing_information.length > 0 && (
                      <p className="text-[10px] text-amber-200/90">
                        Missing: {brief.missing_information.join(" · ")}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowWhy((current) => !current)}
                      className="text-[10px] font-semibold text-[#4E6351] underline decoration-[#5F7562]/40 underline-offset-2 hover:text-[#3F5242]"
                    >
                      {showWhy ? "Hide brief evidence" : "Why this brief?"}
                    </button>

                    {showWhy && (
                      <div className="space-y-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#1F2421]/[0.04] p-2.5">
                        {brief.evidence.length === 0 ? (
                          <p className="text-[10px] text-[#5F6862]">
                            No deterministic evidence yet.
                          </p>
                        ) : (
                          <dl className="grid gap-1 text-[10px] sm:grid-cols-2">
                            {brief.evidence.map((item, index) => (
                              <div key={`${item.label}-${index}`}>
                                <dt className="text-[#78817B]">{item.label}</dt>
                                <dd className="text-[#2C322E]">{item.value}</dd>
                              </div>
                            ))}
                          </dl>
                        )}
                        {brief.sources.length > 0 && (
                          <div className="space-y-1">
                            {brief.sources.map((source, index) => {
                              const url = safeSourceUrl(source.source_url);
                              return (
                                <p
                                  key={`${source.doc_id}-${index}`}
                                  className="text-[10px] text-[#5F6862]"
                                >
                                  {url ? (
                                    <a
                                      href={url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="font-semibold text-[#4E6351] hover:underline"
                                    >
                                      {source.title}
                                    </a>
                                  ) : (
                                    <span className="font-semibold text-[#2C322E]">
                                      {source.title}
                                    </span>
                                  )}{" "}
                                  — {source.publisher}
                                </p>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <p className="text-[10px] text-[#78817B]">{brief.disclaimer}</p>
                  </div>
                )}
              </div>
              )}

              {contact ? (
                <div className="rounded-xl border border-[#5F7562]/25 bg-white/50 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#5F7562]/12 text-[#4E6351]">
                        <UserRound className="h-4 w-4" strokeWidth={1.75} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#4E6351]">
                          Emergency contact
                        </p>
                        <p className="truncate text-sm font-semibold text-[#1F2421]">
                          {contact.name}
                        </p>
                        <p className="text-[10px] text-[#5F6862]">
                          {contact.relationship_label || "Contact"} ·{" "}
                          {contact.preferred_language.toUpperCase()} ·{" "}
                          {contact.emergency_consent ? "Consent on file" : "Consent missing"}
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full bg-[#1F2421]/[0.06] px-2 py-0.5 text-[10px] font-semibold text-[#5F6862]">
                      {contact.is_primary_emergency ? "Primary" : "Contact"}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <p className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-[#1F2421]">
                      <Phone className="h-3 w-3 text-[#5F6862]" strokeWidth={1.75} />
                      {contact.phone_masked}
                    </p>
                    {contactAlert && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${contactAlertTone}`}
                      >
                        Escalation {pretty(contactAlert.status)}
                      </span>
                    )}
                  </div>

                  {contactAlert ? (
                    <div className="mt-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 px-2.5 py-2">
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#5F6862]">
                        <span>
                          Voice:{" "}
                          <strong className="font-semibold text-[#2C322E]">
                            {contactAlert.voice_call_sid ? "attempted" : "none"}
                          </strong>
                        </span>
                        <span>
                          SMS:{" "}
                          <strong className="font-semibold text-[#2C322E]">
                            {contactAlert.sms_message_sid ? "submitted" : "none"}
                          </strong>
                        </span>
                        <span>Provider: {contactAlert.provider}</span>
                        <span>By: {pretty(contactAlert.triggered_by_role)}</span>
                      </div>
                      <p className="mt-1 text-[10px] text-[#5F6862]">
                        {contactAlert.link_expires_at
                          ? `Draft link expires ${new Date(
                              contactAlert.link_expires_at
                            ).toLocaleString()} · opened ${contactAlert.download_count}×`
                          : `Draft link not issued · opened ${contactAlert.download_count}×`}
                      </p>
                      {contactAlert.error_detail && (
                        <p className="mt-1 text-[10px] font-semibold text-[#8C2F2F]">
                          {contactAlert.error_code ? `${contactAlert.error_code}: ` : ""}
                          {contactAlert.error_detail}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-[#5F6862]">
                      No emergency-contact escalation has been attempted for this{" "}
                      {active.incident_id ? "incident" : "lockdown"}.
                    </p>
                  )}

                  {!contact.emergency_consent && (
                    <p className="mt-2 text-[10px] font-semibold text-[#8C2F2F]">
                      This contact has not consented to emergency calls or draft-file sharing.
                    </p>
                  )}

                  {isAdmin && active.incident_id ? (
                    contactReveal && contactReveal.contact_id === contact.id ? (
                      <div className="mt-2 rounded-lg border border-[#5F7562]/25 bg-[#5F7562]/[0.06] px-2.5 py-2">
                        <a
                          href={`tel:${contactReveal.phone_e164}`}
                          className="inline-flex items-center gap-1.5 text-xs font-bold text-[#3F5242] underline decoration-[#5F7562]/40 underline-offset-2 hover:text-[#1F2421]"
                        >
                          <Phone className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Call {contactReveal.phone_e164}
                        </a>
                        <p className="mt-1 text-[10px] text-[#5F6862]">
                          Reveal audited. A tap is required; Guardian does not auto-dial from this
                          dashboard. This does not confirm the call was answered.
                        </p>
                        <p className="mt-1 text-[10px] text-[#78817B]">
                          Emergency: 999 · nearest Thana. Never auto-dial 999.
                        </p>
                      </div>
                    ) : (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleContactReveal()}
                          disabled={contactBusy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#5F7562]/30 px-3 py-1.5 text-[11px] font-semibold text-[#3F5242] hover:bg-[#5F7562]/12 disabled:opacity-60"
                        >
                          <Phone className="h-3.5 w-3.5" strokeWidth={1.75} />
                          {contactBusy ? "Revealing..." : "Reveal & call"}
                        </button>
                        <span className="text-[10px] text-[#78817B]">
                          Admin action · audited
                        </span>
                      </div>
                    )
                  ) : isAdmin ? (
                    <p className="mt-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 px-2.5 py-2 text-[10px] text-[#5F6862]">
                      Lockdown-only alert: the contact number stays masked. Open a linked incident
                      to reveal and call the consented contact.
                    </p>
                  ) : (
                    <p className="mt-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 px-2.5 py-2 text-[10px] text-[#5F6862]">
                      Reviewer view: the full number stays hidden. An admin must reveal and call the
                      consented contact.
                    </p>
                  )}

                  {contactError && (
                    <p className="mt-1 text-[10px] font-semibold text-[#8C2F2F]">{contactError}</p>
                  )}

                  <p className="mt-2 border-t border-[#1F2421]/[0.08] pt-2 text-[10px] font-semibold text-[#8C2F2F]">
                    Emergency services: 999 · nearest police station. Tap-to-call only; never
                    auto-dial.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-400/20 bg-amber-500/[0.06] p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-amber-200/90">
                    No emergency contact on file
                  </p>
                  <p className="mt-1 text-[11px] text-amber-200/80">
                    The owner must complete Guard setup with a consented primary contact before
                    escalation can run. Do not invent or use an unverified number.
                  </p>
                  <p className="mt-2 text-[10px] font-semibold text-[#8C2F2F]">
                    Emergency services: 999 · nearest police station. Tap-to-call only; never
                    auto-dial.
                  </p>
                </div>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-red-400/20 bg-red-500/[0.06] p-3">
                  <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-[#8C2F2F]">
                    <AlertTriangle className="h-3 w-3" /> Trigger source
                  </p>
                  <p className="mt-1 text-xs text-[#1F2421]">
                    {pretty(active.source || active.severity)}
                  </p>
                </div>
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/50 p-3">
                  <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-[#78817B]">
                    <Clock3 className="h-3 w-3" /> {active.kind === "lockdown" ? "Reported" : "Detected"}
                  </p>
                  <p className="mt-1 text-xs text-[#1F2421]">
                    {timeAgo(active.occurred_at)} ·{" "}
                    {new Date(active.occurred_at).toLocaleString()}
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/50 p-3">
                <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.12em] text-[#78817B]">
                  <MapPin className="h-3 w-3" /> Last known location
                </p>
                <p className="mt-1 text-xs text-[#1F2421]">
                  {active.latitude != null && active.longitude != null
                    ? `${active.latitude.toFixed(5)}, ${active.longitude.toFixed(5)}`
                    : activeDevice?.location_sharing === false
                      ? "Location sharing is off for this device"
                      : "Location not available yet"}
                </p>
                {mapUrl && (
                  <a
                    href={mapUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex text-[11px] font-semibold text-[#4E6351] underline decoration-[#5F7562]/40 underline-offset-2 hover:text-[#1F2421]"
                  >
                    Open in Google Maps
                  </a>
                )}
                <p className="mt-1 text-[10px] text-[#78817B]">
                  Source: {activeDevice?.last_location_source || "unknown"} · accuracy{" "}
                  {activeDevice?.last_location_accuracy != null
                    ? `±${Math.round(activeDevice.last_location_accuracy)}m`
                    : "unknown"}{" "}
                  · updated{" "}
                  {activeDevice?.location_age_seconds != null
                    ? ageLabel(activeDevice.location_age_seconds)
                    : "unknown"}
                </p>
                <p className="mt-1 text-[11px] text-[#5F6862]">
                  {active.note || "Guard trigger received from the device."}
                </p>
              </div>

              {active.case_file_status ? (
                <div className="rounded-xl border border-amber-400/20 bg-amber-500/[0.06] p-3 text-[11px] text-amber-200/90">
                  GD case file: {pretty(active.case_file_status)}. Review the incident, verify the
                  device, and contact the owner before filing or sharing location.
                </div>
              ) : active.kind === "lockdown" ? (
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 p-3 text-[11px] text-[#5F6862]">
                  This lockdown has no linked incident file. Use the live map and device record,
                  verify the owner, and record the response in the case file if one is opened.
                </div>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  onClick={() => {
                    setActive(null);
                    onOpenLiveMap();
                  }}
                  className="rounded-xl border border-[#1F2421]/[0.10] px-4 py-2 text-xs font-medium text-[#2C322E] hover:border-red-300/40 hover:text-[#1F2421]"
                >
                  Open live map
                </button>
                {active.incident_id ? (
                  <button
                    onClick={() => {
                      setActive(null);
                      onOpenIncident(active.incident_id);
                    }}
                    className="rounded-xl bg-red-500 px-4 py-2 text-xs font-bold text-white hover:bg-red-400"
                  >
                    Review incident now
                  </button>
                ) : (
                  <button
                    onClick={() => setActive(null)}
                    className="rounded-xl bg-red-500 px-4 py-2 text-xs font-bold text-white hover:bg-red-400"
                  >
                    Acknowledge alert
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
