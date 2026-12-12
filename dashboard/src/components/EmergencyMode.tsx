"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock3,
  Copy,
  ExternalLink,
  ListChecks,
  LocateFixed,
  Lock,
  MapPin,
  MessageSquare,
  Navigation,
  Phone,
  PhoneCall,
  Power,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Sparkles,
  Terminal,
  Timer,
  UserRound,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type * as Leaflet from "leaflet";
import "leaflet/dist/leaflet.css";
import { apiFetch } from "@/lib/api";
import type {
  AdminGuardDevice,
  AdminGuardEvent,
  EmergencyBriefResponse,
  EmergencyContactCallIntentResponse,
  GuardCommand,
  GuardCommandCreateResponse,
  LiveMapEmergency,
} from "@/lib/api";
import { buildDemoEmergencyBrief } from "@/lib/demoFixtures";

type GuardAlert = LiveMapEmergency & {
  alert_key: string;
  kind: "incident" | "lockdown";
  device?: AdminGuardDevice;
};

type AdminActionCommand =
  | "request_checkin"
  | "request_location_ping"
  | "sync_now"
  | "end_lockdown"
  | "stop_siren";

type PendingAction = {
  command: AdminActionCommand;
  label: string;
  detail: string;
  destructive?: boolean;
};

type Props = {
  emergencies: LiveMapEmergency[];
  devices?: AdminGuardDevice[];
  events?: AdminGuardEvent[];
  commands?: GuardCommand[];
  token: string;
  isAdmin: boolean;
  onOpenLiveMap: () => void;
  onOpenIncident: (incidentId: string) => void;
  onOpenGuard?: (deviceId: string) => void;
  onRefresh?: () => void | Promise<void>;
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

function elapsedSince(iso: string | undefined, now: number) {
  if (!iso) return "unknown";
  const started = new Date(iso).getTime();
  if (Number.isNaN(started)) return "unknown";
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}m ${String(secs).padStart(2, "0")}s`;
}

function commandStatusTone(status?: string) {
  switch (status) {
    case "acknowledged":
    case "completed":
    case "done":
      return "border-[#5F7562]/40 bg-[#5F7562]/15 text-[#B9D0BC]";
    case "failed":
    case "expired":
      return "border-[#B94444]/40 bg-[#B94444]/15 text-[#FFB3B3]";
    case "delivered":
      return "border-[#D5A24C]/40 bg-[#D5A24C]/12 text-[#F0CF93]";
    default:
      return "border-white/10 bg-white/[0.05] text-[#A8B2AA]";
  }
}

function eventDotTone(severity?: string) {
  if (severity === "critical") {
    return "bg-[#E05B5B] shadow-[0_0_12px_rgba(224,91,91,0.9)]";
  }
  if (severity === "warning") return "bg-[#D5A24C]";
  return "bg-[#5F7562]";
}

function MiniLockdownMap({
  latitude,
  longitude,
  label,
}: {
  latitude?: number;
  longitude?: number;
  label?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<Leaflet.Map | null>(null);
  const markerRef = useRef<Leaflet.Marker | null>(null);
  const [mapError, setMapError] = useState("");

  useEffect(() => {
    if (latitude == null || longitude == null) return;
    let cancelled = false;

    void (async () => {
      try {
        const leaflet = await import("leaflet");
        if (cancelled || !containerRef.current) return;
        if (!mapRef.current) {
          mapRef.current = leaflet
            .map(containerRef.current, {
              zoomControl: false,
              attributionControl: true,
            })
            .setView([latitude, longitude], 15);
          leaflet
            .tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
              maxZoom: 19,
              attribution: "&copy; OpenStreetMap contributors",
            })
            .addTo(mapRef.current);
          leaflet.control.zoom({ position: "bottomright" }).addTo(mapRef.current);
        }

        const icon = leaflet.divIcon({
          className: "",
          html:
            '<span style="display:block;width:22px;height:22px;border-radius:9999px;background:#E05B5B;border:3px solid #FFFFFF;box-shadow:0 0 0 8px rgba(224,91,91,0.18),0 0 22px rgba(224,91,91,0.85);"></span>',
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });

        if (markerRef.current) {
          markerRef.current.setLatLng([latitude, longitude]).setIcon(icon);
        } else {
          markerRef.current = leaflet
            .marker([latitude, longitude], { icon, title: label || "Guard device" })
            .addTo(mapRef.current);
        }

        mapRef.current.setView([latitude, longitude], mapRef.current.getZoom() || 15);
        window.setTimeout(() => mapRef.current?.invalidateSize(), 120);
      } catch {
        if (!cancelled) {
          setMapError("Map tiles could not load. Use the coordinate link below.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [latitude, longitude, label]);

  useEffect(
    () => () => {
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
    },
    []
  );

  if (latitude == null || longitude == null) {
    return (
      <div className="grid h-[260px] place-items-center rounded-xl border border-dashed border-white/10 bg-[#0A100D] px-6 text-center">
        <div>
          <Navigation className="mx-auto h-7 w-7 text-[#68736B]" strokeWidth={1.5} />
          <p className="mt-2 text-xs font-semibold text-[#D8E0D9]">No GPS fix received</p>
          <p className="mt-1 text-[10px] leading-relaxed text-[#7F8B82]">
            Request a fresh location ping from the response console.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-white/10 bg-[#0A100D]">
      <div
        ref={containerRef}
        className="h-[260px] w-full [filter:grayscale(0.2)_brightness(0.82)_contrast(1.08)]"
      />
      {mapError && (
        <p className="absolute inset-x-2 bottom-2 rounded-lg bg-black/80 px-2 py-1.5 text-[10px] text-white">
          {mapError}
        </p>
      )}
    </div>
  );
}

function ConsoleMetric({
  label,
  value,
  detail,
  icon,
  valueClassName = "text-white",
}: {
  label: string;
  value: React.ReactNode;
  detail: React.ReactNode;
  icon: React.ReactNode;
  valueClassName?: string;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[9px] font-bold uppercase tracking-[0.14em] text-[#7F8B82]">
          {label}
        </p>
        <span className="text-[#68736B]">{icon}</span>
      </div>
      <p className={`mt-2 text-lg font-bold ${valueClassName}`}>{value}</p>
      <p className="mt-0.5 text-[10px] text-[#8D998F]">{detail}</p>
    </div>
  );
}

function ConsoleDataPoint({
  label,
  value,
  mono,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[9px] font-bold uppercase tracking-[0.12em] text-[#68736B]">
        {label}
      </dt>
      <dd
        className={`mt-0.5 break-words text-[11px] font-medium text-[#D8E0D9] ${
          mono ? "font-mono tabular-nums" : ""
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

export default function EmergencyMode({
  emergencies,
  devices,
  events,
  commands,
  token,
  isAdmin,
  onOpenLiveMap,
  onOpenIncident,
  onOpenGuard,
  onRefresh,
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
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionReason, setActionReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [releaseAcknowledged, setReleaseAcknowledged] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const seen = useRef<Set<string>>(new Set());
  const activeRef = useRef<GuardAlert | null>(null);
  activeRef.current = active;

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
    if (!active || !isAdmin || contactBusy) return;
    const path = active.incident_id
      ? `/admin/incidents/${encodeURIComponent(active.incident_id)}/emergency-contact/call-intent`
      : active.device_id
        ? `/admin/guard/devices/${encodeURIComponent(active.device_id)}/emergency-contact/call-intent`
        : "";
    if (!path) {
      setContactError("No emergency record is linked to this alert.");
      return;
    }
    setContactBusy(true);
    setContactError("");
    try {
      const res = await apiFetch<EmergencyContactCallIntentResponse>(
        path,
        { method: "POST" },
        token
      );
      setContactReveal(res);
      if (active.incident_id) void loadBrief(active);
    } catch (err) {
      setContactError(
        err instanceof Error ? err.message : "Could not reveal the emergency contact."
      );
    } finally {
      setContactBusy(false);
    }
  }, [active, isAdmin, token, loadBrief, contactBusy]);

  const startAction = useCallback((action: PendingAction) => {
    setActionNotice("");
    setActionError("");
    setReleaseAcknowledged(false);
    setActionReason(`Emergency response from admin console: ${action.label.toLowerCase()}`);
    setPendingAction(action);
  }, []);

  const submitAction = useCallback(async () => {
    if (!active?.device_id || !isAdmin || !pendingAction || actionBusy) return;
    const reason = actionReason.trim();
    if (reason.length < 3) {
      setActionError("Add a short reason (at least 3 characters) for the audit log.");
      return;
    }
    setActionBusy(true);
    setActionError("");
    setActionNotice("");
    try {
      const res = await apiFetch<GuardCommandCreateResponse>(
        "/admin/guard/commands",
        {
          method: "POST",
          body: JSON.stringify({
            device_id: active.device_id,
            command: pendingAction.command,
            reason,
            expires_in_minutes: 15,
          }),
        },
        token
      );
      setActionNotice(
        res.note ||
          `${pendingAction.label} queued. The device receives it on its next telemetry sync.`
      );
      setPendingAction(null);
      setActionReason("");
      await onRefresh?.();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not queue ${pendingAction.label.toLowerCase()}.`
      );
    } finally {
      setActionBusy(false);
    }
  }, [active, isAdmin, pendingAction, actionBusy, actionReason, token, onRefresh]);

  useEffect(() => {
    setBrief(null);
    setBriefError("");
    setBriefFixture(false);
    setShowWhy(false);
    setContactReveal(null);
    setContactError("");
    setPendingAction(null);
    setActionReason("");
    setActionError("");
    setActionNotice("");
    setReleaseAcknowledged(false);
    const current = activeRef.current;
    if (current) {
      void loadBrief(current);
    }
  }, [active?.alert_key, loadBrief]);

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

  useEffect(() => {
    const lockdownOpen = Boolean(
      active && (active.kind === "lockdown" || active.device?.lockdown_active)
    );
    if (!lockdownOpen) return;
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active?.alert_key, active?.kind, active?.device?.lockdown_active]);

  const activeDeviceEvents = React.useMemo(() => {
    if (!active?.device_id) return [];
    return (events ?? [])
      .filter((event) => event.device_id === active.device_id)
      .slice(0, 8);
  }, [events, active?.device_id]);

  const activeDeviceCommands = React.useMemo(() => {
    if (!active?.device_id) return [];
    return (commands ?? [])
      .filter((command) => command.device_id === active.device_id)
      .slice(0, 6);
  }, [commands, active?.device_id]);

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
  const revealedPhone = contactReveal?.phone_e164 ?? null;
  const canRevealContact = isAdmin && Boolean(active?.incident_id || active?.device_id);
  const isLockdown = Boolean(active?.kind === "lockdown" || activeDevice?.lockdown_active);
  const lockdownConsoleOpen = Boolean(active && isLockdown);
  const activeCommandDevice = active?.device_id || activeDevice?.id || "";
  const commandActionCandidates: Array<
    PendingAction & { icon: React.ReactNode; tone: string }
  > = [
    {
      command: "request_location_ping",
      label: "Location ping",
      detail: "Ask the phone to send a fresh GPS fix now.",
      icon: <LocateFixed className="h-4 w-4" />,
      tone: "border-[#5F7562]/30 text-[#3F5242] hover:bg-[#5F7562]/12",
    },
    {
      command: "request_checkin",
      label: "Check in with owner",
      detail: "Ask the owner to confirm they are safe.",
      icon: <MessageSquare className="h-4 w-4" />,
      tone: "border-[#1F2421]/15 text-[#2C322E] hover:bg-[#1F2421]/[0.05]",
    },
    {
      command: "sync_now",
      label: "Sync device now",
      detail: "Force an immediate Guard status upload.",
      icon: <RefreshCw className="h-4 w-4" />,
      tone: "border-[#1F2421]/15 text-[#2C322E] hover:bg-[#1F2421]/[0.05]",
    },
    {
      command: "stop_siren",
      label: "Stop siren",
      detail: "Silence the on-device siren without ending lockdown.",
      icon: <Siren className="h-4 w-4" />,
      tone: "border-[#B58234]/40 text-[#7A5A20] hover:bg-[#B58234]/12",
    },
    {
      command: "end_lockdown",
      label: "End lockdown",
      detail: "Release the device from lockdown after you verify it is safe.",
      icon: <Power className="h-4 w-4" />,
      tone: "border-[#B94444]/40 text-[#8C2F2F] hover:bg-[#B94444]/10",
      destructive: true,
    },
  ];
  const commandActions = commandActionCandidates.filter(
    (action) =>
      action.command !== "end_lockdown" ||
      Boolean(isLockdown || activeDevice?.lockdown_active)
  );
  const quickActions = commandActions.filter((action) => action.command !== "end_lockdown");
  const releaseAction = commandActions.find((action) => action.command === "end_lockdown");
  const primaryLockdown = Boolean(
    primary.kind === "lockdown" || primary.device?.lockdown_active
  );

  return (
    <>
      {!lockdownConsoleOpen && (
        <div className="pointer-events-none fixed inset-0 z-[60] emergency-frame" aria-hidden="true" />
      )}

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
                {primaryLockdown ? "Lockdown command center" : "Emergency mode"}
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
                <ShieldAlert className="mr-1 inline h-3.5 w-3.5" />{" "}
                {primaryLockdown ? "Open command center" : "Review & act"}
              </button>
            )}
          </div>
        </div>
      </div>

      {active && lockdownConsoleOpen && (
        <div className="fixed inset-0 z-[1200] overflow-y-auto bg-[#080B0A] text-[#EDF2ED]">
          <div
            className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_15%_0%,rgba(185,68,68,0.24),transparent_36%),radial-gradient(circle_at_85%_10%,rgba(95,117,98,0.12),transparent_38%)]"
            aria-hidden="true"
          />

          <header className="sticky top-0 z-30 border-b border-[#B94444]/35 bg-[#0A0D0C]/95 backdrop-blur-xl">
            <div className="h-1 w-full bg-gradient-to-r from-[#7A2727] via-[#E05B5B] to-[#7A2727]" />
            <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-3 px-4 py-3 lg:px-6">
              <div className="flex min-w-0 items-center gap-3">
                <div className="relative grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-[#E05B5B]/40 bg-[#B94444]/15 text-[#FFB3B3]">
                  <span className="absolute inset-0 animate-ping rounded-xl border border-[#E05B5B]/30" />
                  <Siren className="h-6 w-6" />
                </div>
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.24em] text-[#FF9B9B]">
                    <Radio className="h-3 w-3 animate-pulse" /> Lockdown command center
                  </p>
                  <h2 className="truncate text-lg font-bold tracking-tight text-white sm:text-xl">
                    {activeDevice?.label || active.device_label || "Guard device"}
                  </h2>
                  <p className="truncate text-[11px] text-[#A8B2AA]">
                    {activeDevice?.user_name || activeDevice?.user_email || "Unknown owner"} ·{" "}
                    {[activeDevice?.brand, activeDevice?.model].filter(Boolean).join(" ") ||
                      activeDevice?.device_fingerprint ||
                      "Device details unavailable"}
                    {activeDevice?.app_version ? ` · app ${activeDevice.app_version}` : ""}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] ${
                    activeDevice?.online
                      ? "border-[#5F7562]/50 bg-[#5F7562]/15 text-[#B9D0BC]"
                      : "border-[#B94444]/40 bg-[#B94444]/10 text-[#FFB3B3]"
                  }`}
                >
                  {activeDevice?.online ? (
                    <Wifi className="h-3 w-3" />
                  ) : (
                    <WifiOff className="h-3 w-3" />
                  )}
                  {activeDevice?.online ? "Device online" : "Device offline"}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#B94444]/40 bg-[#B94444]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[#FFB3B3]">
                  <Lock className="h-3 w-3" /> Lockdown active
                </span>
                <button
                  type="button"
                  onClick={() => setActive(null)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[10px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.08]"
                >
                  <X className="h-3.5 w-3.5" /> Minimize
                </button>
              </div>
            </div>
            <div className="mx-auto flex max-w-[1500px] flex-wrap items-center gap-x-5 gap-y-1 px-4 pb-2 text-[10px] text-[#93A095] lg:px-6">
              <span className="flex items-center gap-1.5">
                <Timer className="h-3 w-3 text-[#E05B5B]" /> Lockdown reported{" "}
                {timeAgo(active.occurred_at)}
              </span>
              <span className="flex items-center gap-1.5">
                <Clock3 className="h-3 w-3" /> {new Date(clockNow).toLocaleString()}
              </span>
              <span className="flex items-center gap-1.5 text-[#FFB3B3]">
                <Lock className="h-3 w-3" /> Phone stays locked until an admin releases it
              </span>
            </div>
          </header>

          <main className="relative mx-auto w-full max-w-[1500px] space-y-4 px-4 py-4 lg:px-6">
            <section className="overflow-hidden rounded-2xl border border-[#B94444]/30 bg-[#100D0C]/95 p-4 shadow-[0_20px_80px_-30px_rgba(185,68,68,0.5)] sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#E05B5B]">
                    Immediate situation
                  </p>
                  <h3 className="mt-1 text-xl font-bold text-white sm:text-2xl">
                    Guard is locked down — admin release required
                  </h3>
                  <p className="mt-1 max-w-3xl text-xs leading-relaxed text-[#A8B2AA]">
                    The device is reporting an active lockdown. Verify the owner, get a fresh
                    location fix, contact the emergency contact, and only release the device when it
                    is safe. Releasing lockdown does not disarm Guard.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {active.incident_id && (
                    <button
                      type="button"
                      onClick={() => {
                        setActive(null);
                        onOpenIncident(active.incident_id);
                      }}
                      className="rounded-lg bg-[#E05B5B] px-3 py-2 text-[11px] font-bold text-white transition hover:bg-[#F06A6A]"
                    >
                      <ShieldAlert className="mr-1 inline h-3.5 w-3.5" /> Review incident
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setActive(null);
                      onOpenLiveMap();
                    }}
                    className="rounded-lg border border-white/15 bg-white/[0.04] px-3 py-2 text-[11px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.08]"
                  >
                    <MapPin className="mr-1 inline h-3.5 w-3.5" /> Live map
                  </button>
                  {onOpenGuard && activeCommandDevice && (
                    <button
                      type="button"
                      onClick={() => {
                        setActive(null);
                        onOpenGuard(activeCommandDevice);
                      }}
                      className="rounded-lg border border-[#5F7562]/40 bg-[#5F7562]/10 px-3 py-2 text-[11px] font-semibold text-[#B9D0BC] transition hover:bg-[#5F7562]/20"
                    >
                      <ShieldCheck className="mr-1 inline h-3.5 w-3.5" /> Guard console
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                <ConsoleMetric
                  label="Lockdown state"
                  value="ACTIVE"
                  detail="Admin release required"
                  icon={<Lock className="h-4 w-4" />}
                  valueClassName="text-[#FFB3B3]"
                />
                <ConsoleMetric
                  label="Device reachability"
                  value={activeDevice?.online ? "ONLINE" : "OFFLINE"}
                  detail={
                    activeDevice?.seconds_since_seen != null
                      ? `Last seen ${ageLabel(activeDevice.seconds_since_seen)}`
                      : activeDevice?.last_seen_at
                        ? `Last seen ${timeAgo(activeDevice.last_seen_at)}`
                        : "No live connection data"
                  }
                  icon={
                    activeDevice?.online ? (
                      <Wifi className="h-4 w-4" />
                    ) : (
                      <WifiOff className="h-4 w-4" />
                    )
                  }
                  valueClassName={
                    activeDevice?.online ? "text-[#B9D0BC]" : "text-[#FFB3B3]"
                  }
                />
                <ConsoleMetric
                  label="Status age"
                  value={elapsedSince(active.occurred_at, clockNow)}
                  detail={new Date(active.occurred_at).toLocaleTimeString()}
                  icon={<Timer className="h-4 w-4" />}
                  valueClassName="text-[#F0CF93]"
                />
                <ConsoleMetric
                  label="Location fix"
                  value={
                    activeDevice?.location_age_seconds != null
                      ? ageLabel(activeDevice.location_age_seconds)
                      : active.latitude != null
                        ? "Available"
                        : "NO FIX"
                  }
                  detail={
                    activeDevice?.last_location_accuracy != null
                      ? `Accuracy ±${Math.round(activeDevice.last_location_accuracy)}m`
                      : activeDevice?.last_location_source || "Source unknown"
                  }
                  icon={<Navigation className="h-4 w-4" />}
                  valueClassName={
                    active.latitude != null ? "text-[#B9D0BC]" : "text-[#FFB3B3]"
                  }
                />
              </div>
            </section>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_410px]">
              <div className="space-y-4">
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
                  <section className="rounded-2xl border border-white/10 bg-[#0C1210]/90 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8D998F]">
                          <MapPin className="h-3.5 w-3.5" /> Last known position
                        </p>
                        <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-white">
                          {active.latitude != null && active.longitude != null
                            ? `${active.latitude.toFixed(5)}, ${active.longitude.toFixed(5)}`
                            : "No coordinates received"}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {mapUrl && (
                          <a
                            href={mapUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[10px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.08]"
                          >
                            <ExternalLink className="h-3 w-3" /> Open map
                          </a>
                        )}
                        {active.latitude != null && active.longitude != null && (
                          <button
                            type="button"
                            onClick={() => {
                              const latitude = active.latitude;
                              const longitude = active.longitude;
                              if (latitude == null || longitude == null) return;
                              void navigator.clipboard.writeText(
                                `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`
                              );
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[10px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.08]"
                            title="Copy coordinates"
                          >
                            <Copy className="h-3 w-3" /> Copy
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-3">
                      <MiniLockdownMap
                        latitude={active.latitude}
                        longitude={active.longitude}
                        label={active.device_label || activeDevice?.label}
                      />
                    </div>

                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-[#7F8B82]">
                      <span>
                        Source: {activeDevice?.last_location_source || "unknown"}
                      </span>
                      <span>
                        Accuracy:{" "}
                        {activeDevice?.last_location_accuracy != null
                          ? `±${Math.round(activeDevice.last_location_accuracy)}m`
                          : "unknown"}
                      </span>
                      <span>
                        Updated:{" "}
                        {activeDevice?.location_age_seconds != null
                          ? ageLabel(activeDevice.location_age_seconds)
                          : activeDevice?.last_location_at
                            ? timeAgo(activeDevice.last_location_at)
                            : "unknown"}
                      </span>
                    </div>
                  </section>

                  <section className="rounded-2xl border border-white/10 bg-[#0C1210]/90 p-4">
                    <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8D998F]">
                      <Activity className="h-3.5 w-3.5" /> Device telemetry
                    </p>
                    <dl className="mt-3 grid gap-x-4 gap-y-3 sm:grid-cols-2">
                      <ConsoleDataPoint
                        label="Owner"
                        value={
                          activeDevice?.user_name ||
                          activeDevice?.user_email ||
                          "Unknown owner"
                        }
                      />
                      <ConsoleDataPoint
                        label="Account"
                        value={activeDevice?.user_email || "No email on record"}
                      />
                      <ConsoleDataPoint
                        label="Device"
                        value={
                          [activeDevice?.brand, activeDevice?.model]
                            .filter(Boolean)
                            .join(" ") ||
                          activeDevice?.label ||
                          "Unknown device"
                        }
                      />
                      <ConsoleDataPoint
                        label="Android / app"
                        value={`Android ${activeDevice?.android_version || "unknown"} · app ${
                          activeDevice?.app_version || "unknown"
                        }`}
                      />
                      <ConsoleDataPoint
                        label="Battery"
                        value={
                          activeDevice?.battery_percent != null
                            ? `${activeDevice.battery_percent}%`
                            : "Unknown"
                        }
                        mono
                      />
                      <ConsoleDataPoint
                        label="Network / SIM"
                        value={`${activeDevice?.network_type || "network unknown"} · SIM ${
                          activeDevice?.sim_state || "unknown"
                        }`}
                      />
                      <ConsoleDataPoint
                        label="Last seen"
                        value={
                          activeDevice?.seconds_since_seen != null
                            ? ageLabel(activeDevice.seconds_since_seen)
                            : activeDevice?.last_seen_at
                              ? timeAgo(activeDevice.last_seen_at)
                              : "Unknown"
                        }
                      />
                      <ConsoleDataPoint
                        label="Guard service"
                        value={
                          activeDevice?.protection_service_running
                            ? "Protection service running"
                            : "Protection service stopped"
                        }
                      />
                      <ConsoleDataPoint
                        label="Trigger access"
                        value={`Notification listener ${
                          activeDevice?.notification_listener ? "on" : "off"
                        } · Accessibility ${
                          activeDevice?.accessibility_enabled ? "on" : "off"
                        }`}
                      />
                      <ConsoleDataPoint
                        label="Protection"
                        value={`Admin ${
                          activeDevice?.device_admin ? "on" : "off"
                        } · overlay ${activeDevice?.overlay_enabled ? "on" : "off"}`}
                      />
                      <ConsoleDataPoint
                        label="Command channel"
                        value={`${activeDevice?.pending_commands ?? 0} pending · ${
                          activeDevice?.push_ready ? "push ready" : "polling only"
                        }`}
                      />
                      <ConsoleDataPoint
                        label="Guard state"
                        value={
                          activeDevice?.lockdown_active
                            ? "Locked down · armed"
                            : activeDevice?.armed
                              ? "Armed"
                              : "Disarmed"
                        }
                      />
                    </dl>
                  </section>
                </div>

                <section className="rounded-2xl border border-white/10 bg-[#0C1210]/90 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8D998F]">
                      <CircleDot className="h-3.5 w-3.5" /> Device event feed
                    </p>
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[9px] font-semibold text-[#A8B2AA]">
                      {activeDeviceEvents.length} recent
                    </span>
                  </div>
                  {activeDeviceEvents.length === 0 ? (
                    <p className="mt-3 rounded-xl border border-dashed border-white/10 bg-white/[0.02] p-3 text-[11px] text-[#7F8B82]">
                      No Guard events synced for this device yet. Use Sync device now to request a
                      fresh status upload.
                    </p>
                  ) : (
                    <ol className="mt-3 space-y-2">
                      {activeDeviceEvents.map((event) => (
                        <li
                          key={event.id}
                          className="flex gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3"
                        >
                          <span
                            className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${eventDotTone(
                              event.severity
                            )}`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <p className="text-[11px] font-semibold text-white">
                                {pretty(event.event_type)}
                              </p>
                              <span className="text-[9px] text-[#7F8B82]">
                                {timeAgo(event.occurred_at)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[10px] leading-relaxed text-[#A8B2AA]">
                              {event.note}
                            </p>
                            {event.source && (
                              <p className="mt-1 text-[9px] uppercase tracking-[0.12em] text-[#68736B]">
                                {event.source}
                              </p>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>

                {brief && active.incident_id && brief.incident_id === active.incident_id && (
                  <section className="rounded-2xl border border-[#5F7562]/30 bg-[#0E1511]/90 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8D998F]">
                        <Sparkles className="h-3.5 w-3.5 text-[#B9D0BC]" /> Sentinel live brief
                      </p>
                      <button
                        type="button"
                        onClick={() => void loadBrief(active)}
                        disabled={briefLoading}
                        className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[9px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.08] disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${briefLoading ? "animate-spin" : ""}`} />
                        Refresh
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] leading-relaxed text-[#D8E0D9]">
                      {brief.summary}
                    </p>
                    {brief.bullets.length > 0 && (
                      <ul className="mt-2 space-y-1 text-[10px] text-[#A8B2AA]">
                        {brief.bullets.slice(0, 4).map((bullet, index) => (
                          <li key={`${index}-${bullet}`} className="flex gap-1.5">
                            <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-[#5F7562]" />
                            <span>{bullet}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {brief.recommended_actions.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {brief.recommended_actions.slice(0, 3).map((action) => (
                          <span
                            key={action.key}
                            className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-1 text-[9px] text-[#B9D0BC]"
                          >
                            {pretty(action.priority)} · {action.title}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-2 text-[9px] text-[#68736B]">{brief.disclaimer}</p>
                  </section>
                )}
              </div>

              <aside className="space-y-4 xl:sticky xl:top-[132px] xl:self-start">
                <section className="rounded-2xl border border-[#B94444]/30 bg-[#120F0E]/95 p-4 shadow-[0_20px_70px_-35px_rgba(185,68,68,0.7)]">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#FF9B9B]">
                      <Terminal className="h-3.5 w-3.5" /> Response console
                    </p>
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[9px] font-semibold text-[#A8B2AA]">
                      {isAdmin ? "ADMIN · AUDITED" : "READ ONLY"}
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] leading-relaxed text-[#7F8B82]">
                    Actions queue until the phone syncs. Push may deliver sooner. Every action is
                    recorded with your reason.
                  </p>

                  <button
                    type="button"
                    onClick={() =>
                      revealedPhone
                        ? window.open(`tel:${revealedPhone}`, "_self")
                        : void handleContactReveal()
                    }
                    disabled={!isAdmin || contactBusy || (!contact && !canRevealContact)}
                    className="mt-3 flex w-full items-center gap-3 rounded-xl bg-[#5F7562] px-3 py-3 text-left text-white shadow-sm transition hover:bg-[#4E6351] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/15">
                      <Phone className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-bold">
                        {contactBusy
                          ? "Revealing contact..."
                          : revealedPhone
                            ? `Call ${revealedPhone}`
                            : "Reveal & call emergency contact"}
                      </span>
                      <span className="mt-0.5 block truncate text-[10px] text-white/80">
                        {contact
                          ? `${contact.name} · ${contact.relationship_label || "contact"}`
                          : "No consented contact on file"}
                      </span>
                    </span>
                    <PhoneCall className="h-4 w-4 shrink-0 text-white/80" />
                  </button>
                  {contactError && (
                    <p className="mt-2 rounded-lg bg-[#B94444]/15 px-2.5 py-2 text-[10px] font-semibold text-[#FFB3B3]">
                      {contactError}
                    </p>
                  )}

                  {contact ? (
                    <div className="mt-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#5F7562]/15 text-[#B9D0BC]">
                            <UserRound className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-white">
                              {contact.name}
                            </p>
                            <p className="truncate text-[9px] text-[#8D998F]">
                              {contact.relationship_label || "Emergency contact"} ·{" "}
                              {contact.preferred_language.toUpperCase()}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[9px] font-semibold text-[#A8B2AA]">
                          {contact.is_primary_emergency ? "Primary" : "Contact"}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <p className="font-mono text-xs font-semibold tabular-nums text-white">
                          {revealedPhone || contact.phone_masked}
                        </p>
                        {contactAlert && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[9px] font-semibold ${
                              contactAlert.status === "failed"
                                ? "border-[#B94444]/40 bg-[#B94444]/15 text-[#FFB3B3]"
                                : contactAlert.status === "sent" ||
                                    contactAlert.status === "delivered"
                                  ? "border-[#5F7562]/40 bg-[#5F7562]/15 text-[#B9D0BC]"
                                  : "border-[#D5A24C]/40 bg-[#D5A24C]/10 text-[#F0CF93]"
                            }`}
                          >
                            Escalation {pretty(contactAlert.status)}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[9px] text-[#7F8B82]">
                        {contact.emergency_consent ? "Consent on file" : "Consent missing"} ·{" "}
                        {revealedPhone
                          ? "Number revealed (audited)"
                          : "Full number hidden until reveal"}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2 rounded-xl border border-[#D5A24C]/30 bg-[#D5A24C]/10 p-2.5 text-[10px] leading-relaxed text-[#F0CF93]">
                      No emergency contact on file. Verify the owner independently; do not invent
                      or use an unverified number.
                    </p>
                  )}

                  <div className="mt-3 grid gap-2">
                    {quickActions.map((action) => (
                      <button
                        key={action.command}
                        type="button"
                        onClick={() => startAction(action)}
                        disabled={!isAdmin || !activeCommandDevice || actionBusy}
                        className="group flex w-full items-start gap-3 rounded-xl border border-white/10 bg-white/[0.035] p-3 text-left transition hover:border-[#5F7562]/40 hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-50"
                        title={action.detail}
                      >
                        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/[0.05] text-[#B9D0BC]">
                          {action.icon}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-bold text-white">
                            {action.label}
                          </span>
                          <span className="mt-0.5 block text-[10px] leading-relaxed text-[#8D998F]">
                            {action.detail}
                          </span>
                        </span>
                        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[#68736B] group-hover:text-[#B9D0BC]" />
                      </button>
                    ))}
                  </div>

                  {pendingAction && (
                    <div
                      className={`mt-3 rounded-xl border p-3 ${
                        pendingAction.destructive
                          ? "border-[#B94444]/45 bg-[#B94444]/[0.09]"
                          : "border-[#5F7562]/35 bg-[#5F7562]/[0.08]"
                      }`}
                    >
                      <p className="text-xs font-bold text-white">
                        Confirm: {pendingAction.label}
                      </p>
                      <p className="mt-0.5 text-[10px] leading-relaxed text-[#A8B2AA]">
                        {pendingAction.detail}
                      </p>
                      {pendingAction.command === "end_lockdown" && (
                        <>
                          <p className="mt-2 rounded-lg border border-[#B94444]/30 bg-[#B94444]/10 p-2 text-[10px] leading-relaxed text-[#FFB3B3]">
                            This releases the phone from lockdown. Guard stays armed. Confirm the
                            owner is safe and the device is in trusted hands.
                          </p>
                          <label className="mt-2 flex items-start gap-2 text-[10px] leading-relaxed text-[#D8E0D9]">
                            <input
                              type="checkbox"
                              checked={releaseAcknowledged}
                              onChange={(event) =>
                                setReleaseAcknowledged(event.target.checked)
                              }
                              className="mt-0.5 h-3.5 w-3.5 rounded border-white/20 bg-transparent accent-[#B94444]"
                            />
                            <span>
                              I verified the owner or emergency contact and authorise this release.
                            </span>
                          </label>
                        </>
                      )}
                      <input
                        value={actionReason}
                        onChange={(event) => setActionReason(event.target.value)}
                        maxLength={500}
                        placeholder="Reason for this emergency action"
                        className="mt-2 w-full rounded-lg border border-white/15 bg-[#080B0A] px-3 py-2 text-xs text-white outline-none placeholder:text-[#68736B] focus:border-[#5F7562]"
                      />
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void submitAction()}
                          disabled={
                            actionBusy ||
                            actionReason.trim().length < 3 ||
                            (pendingAction.command === "end_lockdown" && !releaseAcknowledged)
                          }
                          className={`rounded-lg px-3 py-1.5 text-[11px] font-bold text-white disabled:cursor-not-allowed disabled:opacity-50 ${
                            pendingAction.destructive
                              ? "bg-[#B94444] hover:bg-[#9E3B3B]"
                              : "bg-[#5F7562] hover:bg-[#4E6351]"
                          }`}
                        >
                          {actionBusy ? "Queueing..." : `Queue ${pendingAction.label}`}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingAction(null)}
                          disabled={actionBusy}
                          className="rounded-lg border border-white/15 px-3 py-1.5 text-[11px] font-semibold text-[#D8E0D9] transition hover:bg-white/[0.06]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {actionNotice && (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-[#5F7562]/15 px-2.5 py-2 text-[10px] font-semibold text-[#B9D0BC]">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {actionNotice}
                    </p>
                  )}
                  {actionError && (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-[#B94444]/15 px-2.5 py-2 text-[10px] font-semibold text-[#FFB3B3]">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      {actionError}
                    </p>
                  )}

                  {releaseAction && (
                    <div className="mt-3 border-t border-white/10 pt-3">
                      <button
                        type="button"
                        onClick={() => startAction(releaseAction)}
                        disabled={!isAdmin || !activeCommandDevice || actionBusy}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#B94444]/45 bg-[#B94444]/10 px-3 py-2.5 text-left text-[#FFB3B3] transition hover:bg-[#B94444]/15 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span className="flex items-center gap-2 text-[11px] font-bold">
                          <Lock className="h-4 w-4" /> Release lockdown
                        </span>
                        <span className="text-[9px] font-semibold uppercase tracking-[0.12em]">
                          Admin only
                        </span>
                      </button>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/10 pt-3 text-[9px] text-[#7F8B82]">
                    <a
                      href="tel:999"
                      className="font-bold text-[#FF9B9B] underline decoration-[#B94444]/50 underline-offset-2"
                    >
                      Emergency services · call 999
                    </a>
                    {onOpenGuard && activeCommandDevice && (
                      <button
                        type="button"
                        onClick={() => {
                          setActive(null);
                          onOpenGuard(activeCommandDevice);
                        }}
                        className="font-semibold text-[#B9D0BC] underline decoration-[#5F7562]/40 underline-offset-2"
                      >
                        Open Guard console
                      </button>
                    )}
                  </div>
                </section>

                <section className="rounded-2xl border border-white/10 bg-[#0C1210]/90 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#8D998F]">
                      <ListChecks className="h-3.5 w-3.5" /> Command activity
                    </p>
                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[9px] font-semibold text-[#A8B2AA]">
                      {activeDeviceCommands.length}
                    </span>
                  </div>
                  {activeDeviceCommands.length === 0 ? (
                    <p className="mt-2 text-[10px] text-[#7F8B82]">
                      No admin commands issued for this device yet.
                    </p>
                  ) : (
                    <ul className="mt-2 space-y-2">
                      {activeDeviceCommands.map((command) => (
                        <li
                          key={command.id}
                          className="rounded-lg border border-white/[0.06] bg-white/[0.025] p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[11px] font-semibold text-white">
                                {pretty(command.command)}
                              </p>
                              <p className="mt-0.5 truncate text-[9px] text-[#7F8B82]">
                                {timeAgo(command.requested_at)}
                                {command.reason ? ` · ${command.reason}` : ""}
                              </p>
                            </div>
                            <span
                              className={`shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-semibold ${commandStatusTone(
                                command.status
                              )}`}
                            >
                              {pretty(command.status)}
                            </span>
                          </div>
                          {command.last_error && (
                            <p className="mt-1 text-[9px] text-[#FFB3B3]">
                              {command.last_error}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="rounded-2xl border border-[#5F7562]/30 bg-[#0E1511]/90 p-4">
                  <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#B9D0BC]">
                    <ShieldCheck className="h-3.5 w-3.5" /> Lockdown protocol
                  </p>
                  <ol className="mt-2 space-y-2 text-[10px] leading-relaxed text-[#A8B2AA]">
                    <li className="flex gap-2">
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#5F7562]/20 text-[9px] font-bold text-[#B9D0BC]">
                        1
                      </span>
                      <span>Call or verify the owner and the consented emergency contact.</span>
                    </li>
                    <li className="flex gap-2">
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#5F7562]/20 text-[9px] font-bold text-[#B9D0BC]">
                        2
                      </span>
                      <span>Request a fresh location ping and review the last known position.</span>
                    </li>
                    <li className="flex gap-2">
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#5F7562]/20 text-[9px] font-bold text-[#B9D0BC]">
                        3
                      </span>
                      <span>
                        Involve emergency services if the owner is unreachable or in immediate
                        danger.
                      </span>
                    </li>
                    <li className="flex gap-2">
                      <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-[#5F7562]/20 text-[9px] font-bold text-[#B9D0BC]">
                        4
                      </span>
                      <span>
                        Release lockdown only after verification. Releasing does not disarm Guard.
                      </span>
                    </li>
                  </ol>
                  <p className="mt-2 border-t border-white/10 pt-2 text-[9px] text-[#68736B]">
                    Admin actions are audited. Remote commands are not instant; they wait for the
                    device to sync.
                  </p>
                </section>
              </aside>
            </div>
          </main>
        </div>
      )}

      {active && !lockdownConsoleOpen && (
        <div className="fixed inset-0 z-[1100] grid place-items-center bg-[#1F2421]/30 p-4 backdrop-blur-md">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="Active emergency"
            className="emergency-frame max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-red-400/50 bg-[#FBF1F1]/95 backdrop-blur-2xl shadow-[0_40px_120px_-20px_rgba(239,68,68,0.55)]"
          >
            <div className="emergency-flash flex items-center justify-between gap-3 px-5 py-4 text-red-50">
              <div className="flex items-center gap-3">
                <div className="grid h-11 w-11 place-items-center rounded-xl bg-white/15">
                  {active.kind === "lockdown" ? (
                    <ShieldAlert className="h-6 w-6" />
                  ) : (
                    <Siren className="h-6 w-6" />
                  )}
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#7A2727]">
                    {active.kind === "lockdown" ? "Lockdown active" : "Live emergency"}
                  </p>
                  <p className="text-base font-bold">
                    {active.kind === "lockdown"
                      ? "Device locked down — immediate action needed"
                      : "Guardian needs an admin decision"}
                  </p>
                  <p className="text-[11px] font-medium text-[#7A2727]/80">
                    {active.device_label || "Unknown device"} · {timeAgo(active.occurred_at)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setActive(null)}
                className="rounded-lg p-1.5 text-[#7A2727] hover:bg-white/10"
                aria-label="Hide emergency details"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div>
                <p className="text-xl font-bold text-[#1F2421]">{active.title}</p>
                <p className="mt-1 text-sm text-[#5F6862]">
                  {pretty(active.category)} · {pretty(active.status)} · Detected{" "}
                  {timeAgo(active.occurred_at)}
                </p>
                {isLockdown && (
                  <p className="mt-2 rounded-lg border border-[#B94444]/25 bg-[#B94444]/[0.07] px-3 py-2 text-sm leading-relaxed text-[#5A2323]">
                    This phone triggered a Guard lockdown and may be unusable for the owner.
                    Verify the owner is safe, reach the emergency contact, then release the
                    lockdown only when it is safe to do so.
                  </p>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#78817B]">
                    Owner
                  </p>
                  <p className="mt-1 truncate text-sm font-semibold text-[#1F2421]">
                    {activeDevice?.user_name || activeDevice?.user_email || "Unknown owner"}
                  </p>
                  <p className="truncate text-[11px] text-[#5F6862]">
                    {activeDevice?.user_email || "No email on record"}
                  </p>
                </div>
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#78817B]">
                    Device
                  </p>
                  <p className="mt-1 truncate text-sm font-semibold text-[#1F2421]">
                    {activeDevice?.label || active.device_label || "Guard device"}
                  </p>
                  <p className="text-[11px] text-[#5F6862]">
                    {activeDevice
                      ? `${activeDevice.online ? "Online" : "Offline"} · ${
                          activeDevice.battery_percent != null
                            ? `${activeDevice.battery_percent}% battery`
                            : "battery unknown"
                        }`
                      : "Live status unavailable"}
                  </p>
                </div>
                <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#78817B]">
                    Last known location
                  </p>
                  <p className="mt-1 text-sm font-semibold text-[#1F2421]">
                    {active.latitude != null && active.longitude != null
                      ? `${active.latitude.toFixed(4)}, ${active.longitude.toFixed(4)}`
                      : "Not available"}
                  </p>
                  {mapUrl ? (
                    <a
                      href={mapUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[11px] font-semibold text-[#4E6351] underline decoration-[#5F7562]/40 underline-offset-2 hover:text-[#1F2421]"
                    >
                      Open map
                    </a>
                  ) : (
                    <p className="text-[11px] text-[#5F6862]">No coordinates yet</p>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#B94444]/35 bg-white/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-[#8C2F2F]">
                    <PhoneCall className="h-3.5 w-3.5" /> Immediate admin actions
                  </p>
                  <span className="rounded-full bg-[#B94444]/12 px-2 py-0.5 text-[10px] font-semibold text-[#8C2F2F]">
                    {isAdmin ? "Admin · audited" : "Admin access required"}
                  </span>
                </div>

                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() =>
                      revealedPhone
                        ? window.open(`tel:${revealedPhone}`, "_self")
                        : void handleContactReveal()
                    }
                    disabled={!isAdmin || contactBusy || (!contact && !canRevealContact)}
                    className="flex items-center gap-2 rounded-lg bg-[#5F7562] px-3 py-2.5 text-left text-white shadow-sm transition hover:bg-[#4E6351] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Phone className="h-4 w-4 shrink-0" />
                    <span>
                      <span className="block text-xs font-bold">
                        {contactBusy
                          ? "Revealing contact..."
                          : revealedPhone
                            ? `Call ${revealedPhone}`
                            : "Reveal & call emergency contact"}
                      </span>
                      <span className="block text-[10px] text-white/80">
                        {contact
                          ? `${contact.name} · ${contact.relationship_label || "contact"}`
                          : "No consented contact on file"}
                      </span>
                    </span>
                  </button>

                  <div className="flex flex-wrap gap-2">
                    {commandActions.map((action) => (
                      <button
                        key={action.command}
                        type="button"
                        onClick={() => startAction(action)}
                        disabled={!isAdmin || !activeCommandDevice || actionBusy}
                        className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border bg-white/80 px-2.5 py-2 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${action.tone}`}
                        title={action.detail}
                      >
                        {action.icon}
                        {action.label}
                      </button>
                    ))}
                  </div>
                </div>

                {pendingAction && (
                  <div
                    className={`mt-3 rounded-lg border p-3 ${
                      pendingAction.destructive
                        ? "border-[#B94444]/35 bg-[#B94444]/[0.06]"
                        : "border-[#5F7562]/30 bg-[#5F7562]/[0.06]"
                    }`}
                  >
                    <p className="text-xs font-bold text-[#1F2421]">
                      Confirm: {pendingAction.label}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[#5F6862]">
                      {pendingAction.detail} The action is recorded in the audit log with your
                      reason.
                    </p>
                    <input
                      value={actionReason}
                      onChange={(event) => setActionReason(event.target.value)}
                      maxLength={500}
                      placeholder="Reason for this emergency action"
                      className="mt-2 w-full rounded-lg border border-[#1F2421]/15 bg-white px-3 py-2 text-xs text-[#1F2421] outline-none focus:border-[#5F7562]"
                    />
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void submitAction()}
                        disabled={actionBusy || actionReason.trim().length < 3}
                        className={`rounded-lg px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50 ${
                          pendingAction.destructive
                            ? "bg-[#B94444] hover:bg-[#9E3B3B]"
                            : "bg-[#5F7562] hover:bg-[#4E6351]"
                        }`}
                      >
                        {actionBusy ? "Queueing..." : `Queue ${pendingAction.label}`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingAction(null)}
                        disabled={actionBusy}
                        className="rounded-lg border border-[#1F2421]/15 px-3 py-1.5 text-[11px] font-semibold text-[#2C322E] hover:bg-[#1F2421]/[0.05]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {actionNotice && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-[#5F7562]/12 px-2.5 py-2 text-[11px] font-semibold text-[#3F5242]">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {actionNotice}
                  </p>
                )}
                {actionError && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-[#B94444]/10 px-2.5 py-2 text-[11px] font-semibold text-[#8C2F2F]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {actionError}
                  </p>
                )}

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#5F6862]">
                  <span>Commands require the phone to sync; push may deliver sooner.</span>
                  <a
                    href="tel:999"
                    className="font-bold text-[#8C2F2F] underline decoration-[#B94444]/40 underline-offset-2"
                  >
                    Emergency services: tap to call 999
                  </a>
                  {onOpenGuard && activeCommandDevice && (
                    <button
                      type="button"
                      onClick={() => {
                        setActive(null);
                        onOpenGuard(activeCommandDevice);
                      }}
                      className="font-semibold text-[#4E6351] underline decoration-[#5F7562]/40 underline-offset-2"
                    >
                      Open Guard console
                    </button>
                  )}
                </div>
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
                    <p className="flex items-center gap-1.5 font-mono text-sm font-semibold tabular-nums text-[#1F2421]">
                      <Phone className="h-3.5 w-3.5 text-[#5F6862]" strokeWidth={1.75} />
                      {revealedPhone || contact.phone_masked}
                    </p>
                    {contactAlert && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${contactAlertTone}`}
                      >
                        Escalation {pretty(contactAlert.status)}
                      </span>
                    )}
                    {!revealedPhone && (
                      <span className="text-[10px] text-[#78817B]">
                        Full number hidden until an admin reveal
                      </span>
                    )}
                  </div>

                  {contactAlert ? (
                    <div className="mt-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 px-2.5 py-2">
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[#5F6862]">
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
                      <p className="mt-1 text-[11px] text-[#5F6862]">
                        {contactAlert.link_expires_at
                          ? `Draft link expires ${new Date(
                              contactAlert.link_expires_at
                            ).toLocaleString()} · opened ${contactAlert.download_count}×`
                          : `Draft link not issued · opened ${contactAlert.download_count}×`}
                      </p>
                      {contactAlert.error_detail && (
                        <p className="mt-1 text-[11px] font-semibold text-[#8C2F2F]">
                          {contactAlert.error_code ? `${contactAlert.error_code}: ` : ""}
                          {contactAlert.error_detail}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-[#5F6862]">
                      No automatic emergency-contact escalation has been attempted for this{" "}
                      {active.incident_id ? "incident" : "lockdown"}. Use Reveal & call above.
                    </p>
                  )}

                  {!contact.emergency_consent && (
                    <p className="mt-2 text-[11px] font-semibold text-[#8C2F2F]">
                      This contact has not consented to emergency calls or draft-file sharing.
                    </p>
                  )}

                  {isAdmin && canRevealContact ? (
                    revealedPhone ? (
                      <div className="mt-2 rounded-lg border border-[#5F7562]/25 bg-[#5F7562]/[0.06] px-3 py-2">
                        <a
                          href={`tel:${revealedPhone}`}
                          className="inline-flex items-center gap-1.5 text-sm font-bold text-[#3F5242] underline decoration-[#5F7562]/40 underline-offset-2 hover:text-[#1F2421]"
                        >
                          <Phone className="h-4 w-4" strokeWidth={1.75} />
                          Call {revealedPhone}
                        </a>
                        <p className="mt-1 text-[11px] text-[#5F6862]">
                          Reveal audited. A tap is required; Guardian does not auto-dial. This does
                          not confirm the call was answered.
                        </p>
                      </div>
                    ) : (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleContactReveal()}
                          disabled={contactBusy}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#5F7562] px-3 py-2 text-xs font-bold text-white hover:bg-[#4E6351] disabled:opacity-60"
                        >
                          <Phone className="h-3.5 w-3.5" strokeWidth={1.75} />
                          {contactBusy ? "Revealing..." : "Reveal & call"}
                        </button>
                        <span className="text-[11px] text-[#78817B]">
                          Admin action · audited
                        </span>
                      </div>
                    )
                  ) : (
                    <p className="mt-2 rounded-lg border border-[#1F2421]/[0.08] bg-[#F0F1EE]/70 px-2.5 py-2 text-[11px] text-[#5F6862]">
                      Reviewer view: the full number stays hidden. An admin must reveal and call the
                      consented contact.
                    </p>
                  )}

                  {contactError && (
                    <p className="mt-1 text-[11px] font-semibold text-[#8C2F2F]">{contactError}</p>
                  )}

                  <p className="mt-2 border-t border-[#1F2421]/[0.08] pt-2 text-[11px] font-semibold text-[#8C2F2F]">
                    Emergency services: 999 · nearest police station. Tap-to-call only; never
                    auto-dial.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-amber-400/30 bg-amber-500/[0.08] p-3">
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#7A5A20]">
                    No emergency contact on file
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#5F4A24]">
                    The owner must complete Guard setup with a consented primary contact before
                    escalation can run. Do not invent or use an unverified number.
                  </p>
                  <a
                    href="tel:999"
                    className="mt-2 inline-flex text-xs font-bold text-[#8C2F2F] underline decoration-[#B94444]/40 underline-offset-2"
                  >
                    Emergency services: tap to call 999
                  </a>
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
                    Hide details — keep monitoring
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
