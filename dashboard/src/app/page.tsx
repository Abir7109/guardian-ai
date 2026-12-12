"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Ban,
  BatteryMedium,
  Bell,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  FileWarning,
  Layers,
  Lock,
  LogOut,
  Map,
  MapPin,
  Moon,
  Power,
  RefreshCw,
  ScrollText,
  Search,
  Send,
  Shield,
  Siren,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  AdminGuardDevice,
  AdminGuardEvent,
  AdminIncident,
  AdminNotificationRow,
  AdminUser,
  AIAssessment,
  AIMonitoring,
  apiFetch,
  AppConfigValues,
  AppRelease,
  AuditLogEntry,
  AuthTokenResponse,
  AutopilotStatus,
  CaseFileDetail,
  CaseFileListItem,
  DashboardResponse,
  GuardCommand,
  GuardCommandCreateResponse,
  KnowledgeDoc,
  LiveMapResponse,
  NotificationSendResult,
  REFRESH_STORAGE_KEY,
  TOKEN_STORAGE_KEY,
  UsageOverview,
} from "@/lib/api";
import AiCopilot from "@/components/AiCopilot";
import AutopilotHUD from "@/components/AutopilotHUD";
import AutopilotPanel from "@/components/AutopilotPanel";
import CommandCenter from "@/components/CommandCenter";
import CommandPalette from "@/components/CommandPalette";
import DeviceLogs from "@/components/DeviceLogs";
import EmergencyMode from "@/components/EmergencyMode";
import IncidentAgentDossier from "@/components/IncidentAgentDossier";
import LiveGuardMap from "@/components/LiveGuardMap";
import OverviewDashboard from "@/components/OverviewDashboard";
import AnimatedGradient from "@/components/ui/animated-gradient";
import { downloadCaseFilePdf } from "@/lib/pdf";
import type { TabId } from "@/lib/navigation";

export const dynamic = "force-dynamic";

const REVIEW_TRANSITIONS: Record<string, string[]> = {
  submitted_for_review: ["under_review", "additional_info_requested", "closed"],
  under_review: ["additional_info_requested", "approved", "closed"],
  additional_info_requested: ["under_review", "closed"],
  approved: ["closed"],
  closed: [],
};

const REVIEW_DECISION_LABELS: Record<string, string> = {
  under_review: "Mark Under Review",
  additional_info_requested: "Request Additional Info",
  approved: "Approve Internal Draft",
  closed: "Close Internal Review",
};

function allowedReviewDecisions(status: string): string[] {
  return REVIEW_TRANSITIONS[status] ?? [];
}

function defaultReviewDecision(status: string): string {
  if (status === "under_review") return "approved";
  return allowedReviewDecisions(status)[0] ?? "";
}

const REVIEW_STATUS_SET = new Set([
  "submitted_for_review",
  "under_review",
  "additional_info_requested",
]);

function incidentTone(status: string): { color: string; bg: string; label: string } {
  switch (status) {
    case "active":
      return { color: "#B94444", bg: "rgba(185,68,68,0.10)", label: "Active" };
    case "submitted_for_review":
      return { color: "#B58A42", bg: "rgba(181,138,66,0.12)", label: "Submitted" };
    case "under_review":
      return { color: "#687A7B", bg: "rgba(104,122,123,0.12)", label: "In review" };
    case "additional_info_requested":
      return { color: "#B8764C", bg: "rgba(184,118,76,0.12)", label: "Awaiting info" };
    case "approved":
      return { color: "#5F7562", bg: "rgba(95,117,98,0.12)", label: "Approved" };
    case "rejected":
      return { color: "#B55858", bg: "rgba(181,88,88,0.12)", label: "Rejected" };
    default:
      return { color: "#6E7871", bg: "rgba(110,120,113,0.12)", label: "Closed" };
  }
}

function queuePriority(status: string): number {
  switch (status) {
    case "active":
      return 0;
    case "additional_info_requested":
      return 1;
    case "submitted_for_review":
      return 2;
    case "under_review":
      return 3;
    case "approved":
      return 4;
    case "rejected":
      return 5;
    default:
      return 6;
  }
}

function relativeAge(iso?: string): string {
  if (!iso) return "unknown";
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff) || diff < 0) return "now";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

type CaseFilePayload = {
  occurred_at?: string;
  location?: string;
  location_accuracy_meters?: number | null;
  coordinates_available?: boolean;
  device_description?: string;
  imei_masked?: string;
  narrative?: string;
  actions_completed?: string[];
  timeline_count?: number;
};

// Live emergency alerts are enabled; stale test events fall outside the 30-minute
// live-map window, and new critical Guard events should surface immediately.
const SHOW_LIVE_EMERGENCY_ALERTS = true;

const AUTOPILOT_TAB_SEQUENCE: TabId[] = [
  "overview",
  "incidents",
  "guard",
  "live",
  "logs",
  "casefiles",
];

export default function AdminDashboardPage() {
  const [token, setToken] = useState<string>("");
  const [email, setEmail] = useState<string>("admin@guardianai.app");
  const [password, setPassword] = useState<string>("");
  const [authError, setAuthError] = useState<string>("");
  const [tab, setTab] = useState<TabId>("overview");
  const [railExpanded, setRailExpanded] = useState<boolean>(false);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const saved = window.localStorage.getItem("guardian-theme");
    const initial = saved === "dark" ? "dark" : "light";
    setTheme(initial);
    document.documentElement.classList.toggle("dark", initial === "dark");
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      document.documentElement.classList.toggle("dark", next === "dark");
      window.localStorage.setItem("guardian-theme", next);
      return next;
    });
  };
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const devAutoLogin =
    process.env.NODE_ENV === "development" &&
    process.env.NEXT_PUBLIC_DEV_AUTO_LOGIN === "true";
  const [autoLoginPending, setAutoLoginPending] = useState<boolean>(devAutoLogin);

  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [incidents, setIncidents] = useState<AdminIncident[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userActionBusy, setUserActionBusy] = useState<string>("");
  const [userNotice, setUserNotice] = useState<string>("");
  const [knowledge, setKnowledge] = useState<KnowledgeDoc[]>([]);
  const [monitoring, setMonitoring] = useState<AIMonitoring | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [guardDevices, setGuardDevices] = useState<AdminGuardDevice[]>([]);
  const [guardEvents, setGuardEvents] = useState<AdminGuardEvent[]>([]);
  const [guardDeviceFilter, setGuardDeviceFilter] = useState<string>("all");
  const [guardView, setGuardView] = useState<"all" | "lockdown" | "online" | "offline">("all");
  const [commandComposerOpen, setCommandComposerOpen] = useState<boolean>(false);
  const [guardDeviceActionBusy, setGuardDeviceActionBusy] = useState<string>("");
  const [guardDeviceNotice, setGuardDeviceNotice] = useState<string>("");
  const [role, setRole] = useState<string>("");
  const [liveMap, setLiveMap] = useState<LiveMapResponse | null>(null);
  const [commands, setCommands] = useState<GuardCommand[]>([]);
  const [commandStatusFilter, setCommandStatusFilter] = useState<string>("all");
  const [caseFiles, setCaseFiles] = useState<CaseFileListItem[]>([]);
  const [caseFileStatusFilter, setCaseFileStatusFilter] = useState<string>("all");
  const [selectedCaseFile, setSelectedCaseFile] = useState<CaseFileDetail | null>(null);
  const [caseFileLoading, setCaseFileLoading] = useState<boolean>(false);
  const [caseFileError, setCaseFileError] = useState<string>("");
  const [caseFileNotice, setCaseFileNotice] = useState<string>("");

  const [appReleases, setAppReleases] = useState<AppRelease[]>([]);
  const [appConfig, setAppConfig] = useState<AppConfigValues | null>(null);
  const [appUsage, setAppUsage] = useState<UsageOverview | null>(null);
  const [sentNotifications, setSentNotifications] = useState<AdminNotificationRow[]>([]);
  const [appControlBusy, setAppControlBusy] = useState<string>("");
  const [appControlNotice, setAppControlNotice] = useState<string>("");
  const [appControlError, setAppControlError] = useState<string>("");
  const [usageDays, setUsageDays] = useState<string>("7");
  const [releaseForm, setReleaseForm] = useState({
    version_code: "",
    version_name: "",
    min_supported_version_code: "",
    apk_url: "",
    sha256: "",
    size_bytes: "",
    release_notes: "",
  });
  const [configForm, setConfigForm] = useState({
    command_poll_minutes: "15",
    force_update_message: "",
    maintenance_banner: "",
    admin_messages_enabled: true,
    photo_capture_default: true,
  });
  const [notifyForm, setNotifyForm] = useState<{
    target_type: "all" | "user" | "device";
    target_id: string;
    title: string;
    body: string;
    high_priority: boolean;
  }>({
    target_type: "all",
    target_id: "",
    title: "",
    body: "",
    high_priority: false,
  });

  const [autopilotStatus, setAutopilotStatus] = useState<AutopilotStatus | null>(null);
  const [autopilotBusy, setAutopilotBusy] = useState<boolean>(false);
  const [autopilotNotice, setAutopilotNotice] = useState<string>("");
  const [autopilotError, setAutopilotError] = useState<string>("");
  const [autopilotPaused, setAutopilotPaused] = useState<boolean>(false);
  const autopilotPauseTimer = useRef<number | null>(null);

  const [aiAssessment, setAiAssessment] = useState<AIAssessment | null>(null);
  const [aiAssessmentBusy, setAiAssessmentBusy] = useState<boolean>(false);
  const [aiAssessmentError, setAiAssessmentError] = useState<string>("");
  const [aiSummaryBusy, setAiSummaryBusy] = useState<boolean>(false);
  const [aiSummaryNotice, setAiSummaryNotice] = useState<string>("");

  const [commandDeviceId, setCommandDeviceId] = useState<string>("");
  const [commandType, setCommandType] = useState<string>("request_checkin");
  const [commandReason, setCommandReason] = useState<string>("");
  const [commandExpiry, setCommandExpiry] = useState<string>("15");
  const [commandConfirmOpen, setCommandConfirmOpen] = useState<boolean>(false);
  const [commandBusy, setCommandBusy] = useState<boolean>(false);
  const [commandError, setCommandError] = useState<string>("");
  const [commandNotice, setCommandNotice] = useState<string>("");

  const [selectedIncident, setSelectedIncident] = useState<AdminIncident | null>(null);
  const [reviewDecision, setReviewDecision] = useState<string>("under_review");
  const [reviewNotes, setReviewNotes] = useState<string>("");
  const [reviewBusy, setReviewBusy] = useState<boolean>(false);
  const [incidentQuery, setIncidentQuery] = useState<string>("");
  const [incidentFilter, setIncidentFilter] = useState<"all" | "active" | "review" | "closed">(
    "all"
  );

  const incidentQueue = useMemo(() => {
    const needle = incidentQuery.trim().toLowerCase();
    return incidents
      .filter((incident) => {
        if (incidentFilter === "active" && incident.status !== "active") return false;
        if (incidentFilter === "review" && !REVIEW_STATUS_SET.has(incident.status)) return false;
        if (
          incidentFilter === "closed" &&
          incident.status !== "closed" &&
          incident.status !== "rejected"
        )
          return false;
        if (!needle) return true;
        return [
          incident.title,
          incident.category,
          incident.device_name,
          incident.imei_masked,
          incident.status,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(needle);
      })
      .sort(
        (a, b) =>
          queuePriority(a.status) - queuePriority(b.status) ||
          new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime()
      );
  }, [incidents, incidentFilter, incidentQuery]);

  const incidentCounts = useMemo(
    () => ({
      all: incidents.length,
      active: incidents.filter((incident) => incident.status === "active").length,
      review: incidents.filter((incident) => REVIEW_STATUS_SET.has(incident.status)).length,
      closed: incidents.filter(
        (incident) => incident.status === "closed" || incident.status === "rejected"
      ).length,
    }),
    [incidents]
  );

  const guardDeviceRows = useMemo(
    () =>
      [...guardDevices].sort(
        (a, b) =>
          Number(b.lockdown_active) - Number(a.lockdown_active) ||
          Number(b.online) - Number(a.online) ||
          (a.label || "").localeCompare(b.label || "")
      ),
    [guardDevices]
  );

  const guardFleet = useMemo(() => {
    const lockdown = guardDevices.filter((device) => device.lockdown_active).length;
    const online = guardDevices.filter(
      (device) => device.online && !device.lockdown_active
    ).length;
    return {
      total: guardDevices.length,
      lockdown,
      online,
      offline: guardDevices.length - lockdown - online,
    };
  }, [guardDevices]);

  const guardVisibleDevices = useMemo(
    () =>
      guardDeviceRows.filter((device) => {
        if (guardView === "lockdown") return device.lockdown_active;
        if (guardView === "online") return device.online && !device.lockdown_active;
        if (guardView === "offline") return !device.online && !device.lockdown_active;
        return true;
      }),
    [guardDeviceRows, guardView]
  );

  const [newDocId, setNewDocId] = useState("");
  const [newDocTitle, setNewDocTitle] = useState("");
  const [newDocPublisher, setNewDocPublisher] = useState("");
  const [newDocUrl, setNewDocUrl] = useState("");
  const [newDocContent, setNewDocContent] = useState("");

  useEffect(() => {
    const saved = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    const savedRole = window.sessionStorage.getItem("guardian_admin_role");
    if (savedRole) setRole(savedRole);
    if (saved) {
      setToken(saved);
      setAutoLoginPending(false);
      return;
    }
    if (!devAutoLogin) {
      setAutoLoginPending(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch<AuthTokenResponse>("/auth/login", {
          method: "POST",
          body: JSON.stringify({
            email: process.env.NEXT_PUBLIC_DEV_ADMIN_EMAIL || "admin@guardianai.app",
            password: process.env.NEXT_PUBLIC_DEV_ADMIN_PASSWORD || "",
          }),
        });
        if (cancelled) return;
        if (res.role !== "admin" && res.role !== "reviewer") {
          throw new Error("Dev auto-login account is not an admin or reviewer.");
        }
        window.sessionStorage.setItem(TOKEN_STORAGE_KEY, res.access_token);
        window.sessionStorage.setItem(REFRESH_STORAGE_KEY, res.refresh_token);
        window.sessionStorage.setItem("guardian_admin_role", res.role);
        setRole(res.role);
        setToken(res.access_token);
      } catch (err) {
        if (!cancelled) {
          setAuthError(err instanceof Error ? err.message : "Dev auto-login failed");
        }
      } finally {
        if (!cancelled) setAutoLoginPending(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [devAutoLogin]);

  useEffect(() => {
    const onTokenRefreshed = (event: Event) => {
      const detail = (event as CustomEvent<AuthTokenResponse>).detail;
      if (detail?.access_token) setToken(detail.access_token);
      if (detail?.role) setRole(detail.role);
    };
    window.addEventListener("guardian:token-refreshed", onTokenRefreshed);
    return () => window.removeEventListener("guardian:token-refreshed", onTokenRefreshed);
  }, []);

  useEffect(() => {
    if (!appConfig) return;
    setConfigForm({
      command_poll_minutes: String(appConfig.command_poll_minutes),
      force_update_message: appConfig.force_update_message || "",
      maintenance_banner: appConfig.maintenance_banner || "",
      admin_messages_enabled: appConfig.admin_messages_enabled,
      photo_capture_default: appConfig.photo_capture_default,
    });
  }, [appConfig]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const refreshAutopilotStatus = useCallback(
    async (authToken: string) => {
      if (role !== "admin") return;
      try {
        const status = await apiFetch<AutopilotStatus>(
          "/admin/autopilot/status",
          {},
          authToken
        );
        setAutopilotStatus(status);
      } catch {
        // Reviewers do not have admin autopilot access; transient failures are ignored.
      }
    },
    [role]
  );

  const refreshAppControl = useCallback(
    async (authToken: string) => {
      if (role !== "admin") return;
      try {
        const [releases, cfg, usage, sent] = await Promise.all([
          apiFetch<AppRelease[]>("/admin/app/releases", {}, authToken),
          apiFetch<{ values: AppConfigValues }>("/admin/app/config", {}, authToken),
          apiFetch<UsageOverview>("/admin/usage/overview?days=7", {}, authToken),
          apiFetch<AdminNotificationRow[]>("/admin/notifications?limit=50", {}, authToken),
        ]);
        setAppReleases(releases);
        setAppConfig(cfg.values);
        setAppUsage(usage);
        setSentNotifications(sent);
      } catch {
        // App control is admin-only; reviewers keep the read-only view.
      }
    },
    [role]
  );

  const loadAllData = useCallback(async (authToken: string) => {
    setLoading(true);
    setError("");
    try {
      const [d, inc, kb, mon, logs, guard, guardLog, live, cmds, files] = await Promise.all([
        apiFetch<DashboardResponse>("/admin/dashboard", {}, authToken),
        apiFetch<AdminIncident[]>("/admin/incidents", {}, authToken),
        apiFetch<KnowledgeDoc[]>("/admin/knowledge", {}, authToken),
        apiFetch<AIMonitoring>("/admin/ai-monitoring", {}, authToken),
        apiFetch<AuditLogEntry[]>("/admin/audit-logs", {}, authToken),
        apiFetch<AdminGuardDevice[]>("/admin/guard/devices", {}, authToken),
        apiFetch<AdminGuardEvent[]>("/admin/guard/events?limit=100", {}, authToken),
        apiFetch<LiveMapResponse>("/admin/guard/live-map", {}, authToken),
        apiFetch<GuardCommand[]>("/admin/guard/commands?limit=50", {}, authToken),
        apiFetch<CaseFileListItem[]>("/admin/case-files?limit=200", {}, authToken),
      ]);
      setDashboard(d);
      setIncidents(inc);
      setKnowledge(kb);
      setMonitoring(mon);
      setAuditLogs(logs);
      setGuardDevices(guard);
      setGuardEvents(guardLog);
      setLiveMap(live);
      setCommands(cmds);
      setCaseFiles(files);
      setCommandDeviceId((current) => current || guard[0]?.id || "");
      await refreshAutopilotStatus(authToken);
      try {
        const u = await apiFetch<AdminUser[]>("/admin/users", {}, authToken);
        setUsers(u);
      } catch {
        // Reviewers do not have admin-only /admin/users access
        setUsers([]);
      }
      await refreshAppControl(authToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load backend data");
    } finally {
      setLoading(false);
    }
  }, [refreshAutopilotStatus, refreshAppControl]);

  useEffect(() => {
    if (token) {
      loadAllData(token);
    }
  }, [token, loadAllData]);

  useEffect(() => {
    if (!token) return;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const [live, guard, inc, files, cmds] = await Promise.all([
          apiFetch<LiveMapResponse>("/admin/guard/live-map", {}, token),
          apiFetch<AdminGuardDevice[]>("/admin/guard/devices", {}, token),
          apiFetch<AdminIncident[]>("/admin/incidents", {}, token),
          apiFetch<CaseFileListItem[]>("/admin/case-files?limit=200", {}, token),
          apiFetch<GuardCommand[]>("/admin/guard/commands?limit=50", {}, token),
        ]);
        setLiveMap(live);
        setGuardDevices(guard);
        setIncidents(inc);
        setCaseFiles(files);
        setCommands(cmds);
        await refreshAutopilotStatus(token);
      } catch {
        // Ignore transient polling failures; manual Refresh still reports errors.
      }
    };
    const interval = window.setInterval(poll, 12000);
    return () => window.clearInterval(interval);
  }, [token, refreshAutopilotStatus]);

  useEffect(() => {
    if (!autopilotStatus?.armed) {
      setAutopilotPaused(false);
      return;
    }
    const cycleSeconds = Math.max(5, autopilotStatus.config.takeover_cycle_seconds || 15);
    const interval = window.setInterval(() => {
      if (document.hidden || autopilotPaused) return;
      setTab((current) => {
        const index = AUTOPILOT_TAB_SEQUENCE.indexOf(current);
        return AUTOPILOT_TAB_SEQUENCE[(index + 1) % AUTOPILOT_TAB_SEQUENCE.length];
      });
    }, cycleSeconds * 1000);
    return () => window.clearInterval(interval);
  }, [autopilotStatus?.armed, autopilotStatus?.config.takeover_cycle_seconds, autopilotPaused]);

  useEffect(() => {
    if (!autopilotStatus?.armed) return;
    const pause = () => {
      setAutopilotPaused(true);
      if (autopilotPauseTimer.current) window.clearTimeout(autopilotPauseTimer.current);
      autopilotPauseTimer.current = window.setTimeout(
        () => setAutopilotPaused(false),
        30000
      );
    };
    window.addEventListener("pointerdown", pause);
    window.addEventListener("keydown", pause);
    return () => {
      window.removeEventListener("pointerdown", pause);
      window.removeEventListener("keydown", pause);
      if (autopilotPauseTimer.current) window.clearTimeout(autopilotPauseTimer.current);
    };
  }, [autopilotStatus?.armed]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    try {
      const res = await apiFetch<AuthTokenResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if (res.role !== "admin" && res.role !== "reviewer") {
        setAuthError("Access denied: Reviewer or Admin role is required.");
        return;
      }
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, res.access_token);
      window.sessionStorage.setItem(REFRESH_STORAGE_KEY, res.refresh_token);
      window.sessionStorage.setItem("guardian_admin_role", res.role);
      setRole(res.role);
      setToken(res.access_token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  function handleLogout() {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    window.sessionStorage.removeItem(REFRESH_STORAGE_KEY);
    window.sessionStorage.removeItem("guardian_admin_role");
    setToken("");
    setRole("");
    setDashboard(null);
    setLiveMap(null);
    setCaseFiles([]);
    setSelectedCaseFile(null);
    setCommands([]);
    setAutopilotStatus(null);
    setAutopilotNotice("");
    setAutopilotError("");
    setAutopilotPaused(false);
  }

  async function submitReview(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedIncident || !reviewNotes.trim() || reviewBusy) return;
    if (!allowedReviewDecisions(selectedIncident.status).includes(reviewDecision)) {
      setError("That review decision is not valid for the current incident status.");
      return;
    }
    setError("");
    setReviewBusy(true);
    try {
      await apiFetch(
        `/admin/incidents/${selectedIncident.id}/review`,
        {
          method: "POST",
          body: JSON.stringify({ decision: reviewDecision, notes: reviewNotes }),
        },
        token
      );
      setReviewNotes("");
      setSelectedIncident(null);
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Review submission failed");
    } finally {
      setReviewBusy(false);
    }
  }

  async function runAiAssessment() {
    if (!selectedIncident) return;
    setAiAssessmentBusy(true);
    setAiAssessmentError("");
    try {
      const res = await apiFetch<AIAssessment>(
        `/ai/assess/${selectedIncident.id}`,
        {},
        token
      );
      setAiAssessment(res);
    } catch (err) {
      setAiAssessmentError(err instanceof Error ? err.message : "AI assessment failed");
    } finally {
      setAiAssessmentBusy(false);
    }
  }

  async function generateAiSummary() {
    if (!selectedIncident) return;
    setAiSummaryBusy(true);
    setAiSummaryNotice("");
    try {
      const res = await apiFetch<{ summary: string; provider_used: string; used_fallback: boolean }>(
        `/ai/summarise?incident_id=${encodeURIComponent(selectedIncident.id)}`,
        { method: "POST" },
        token
      );
      setSelectedIncident((current) =>
        current ? { ...current, ai_summary: res.summary } : current
      );
      setIncidents((current) =>
        current.map((incident) =>
          incident.id === selectedIncident.id
            ? { ...incident, ai_summary: res.summary }
            : incident
        )
      );
      setAiSummaryNotice(
        res.used_fallback
          ? "Summary generated with deterministic fallback."
          : `Summary generated with ${res.provider_used}.`
      );
    } catch (err) {
      setAiSummaryNotice(err instanceof Error ? err.message : "AI summary failed");
    } finally {
      setAiSummaryBusy(false);
    }
  }

  async function toggleDoc(id: string) {
    setError("");
    try {
      await apiFetch(`/admin/knowledge/${id}/toggle`, { method: "POST" }, token);
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to toggle knowledge document");
    }
  }

  async function reindexDoc(id: string) {
    setError("");
    try {
      await apiFetch(`/admin/knowledge/${id}/reindex`, { method: "POST" }, token);
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-index knowledge document");
    }
  }

  async function addKnowledgeDoc(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch(
        "/admin/knowledge",
        {
          method: "POST",
          body: JSON.stringify({
            id: newDocId,
            title: newDocTitle,
            publisher: newDocPublisher,
            source_url: newDocUrl,
            last_verified: new Date().toISOString().slice(0, 10),
            language: "bilingual",
            jurisdiction: "BD",
            content: newDocContent,
          }),
        },
        token
      );
      setNewDocId("");
      setNewDocTitle("");
      setNewDocPublisher("");
      setNewDocUrl("");
      setNewDocContent("");
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add knowledge document");
    }
  }

  async function updateUserRole(userId: string, role: "user" | "reviewer" | "admin") {
    setError("");
    try {
      await apiFetch(
        `/admin/users/${userId}/role`,
        { method: "PATCH", body: JSON.stringify({ role }) },
        token
      );
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user role");
    }
  }

  async function deleteUser(user: AdminUser) {
    if (!isAdmin || userActionBusy) return;
    if (
      !window.confirm(
        `Permanently delete "${user.full_name}" (${user.email})?\n\n` +
          "This removes the account and all of their incidents, contacts, devices, " +
          "guard events, captured photos, alerts, and notifications from the server. " +
          "This cannot be undone."
      )
    ) {
      return;
    }
    setError("");
    setUserNotice("");
    setUserActionBusy(user.id);
    try {
      await apiFetch(`/admin/users/${user.id}`, { method: "DELETE" }, token);
      setUsers((current) => current.filter((item) => item.id !== user.id));
      setUserNotice(`Permanently deleted ${user.email}.`);
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user");
    } finally {
      setUserActionBusy("");
    }
  }

  async function deleteGuardDevice(device: AdminGuardDevice) {
    if (!isAdmin || guardDeviceActionBusy) return;
    const label = device.label || device.device_fingerprint.slice(0, 12);
    const owner = device.user_email || device.user_id;
    if (
      !window.confirm(
        `Remove "${label}" AND permanently delete its owner account (${owner})?\n\n` +
          "This removes the device plus the owner's incidents, contacts, captured photos, " +
          "alerts, commands, and all other account data from the server. " +
          "This cannot be undone."
      )
    ) {
      return;
    }
    setError("");
    setGuardDeviceNotice("");
    setGuardDeviceActionBusy(device.id);
    try {
      const result = await apiFetch<{
        status: string;
        user_deleted?: boolean;
        user_email?: string | null;
        user_id?: string;
      }>(`/admin/guard/devices/${device.id}`, { method: "DELETE" }, token);
      setGuardDevices((current) => current.filter((item) => item.id !== device.id));
      setGuardEvents((current) => current.filter((item) => item.device_id !== device.id));
      setCommands((current) => current.filter((item) => item.device_id !== device.id));
      setLiveMap((current) =>
        current
          ? {
              ...current,
              devices: current.devices.filter((item) => item.id !== device.id),
            }
          : current
      );
      setCommandDeviceId((current) => (current === device.id ? "" : current));
      setUsers((current) => current.filter((item) => item.id !== device.user_id));
      setGuardDeviceNotice(
        result.user_deleted
          ? `Removed Guard device "${label}" and permanently deleted owner account ${
              result.user_email || owner
            }.`
          : `Removed Guard device "${label}".`
      );
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete Guard device");
    } finally {
      setGuardDeviceActionBusy("");
    }
  }

  async function blockUser(user: AdminUser) {
    if (!isAdmin || userActionBusy) return;
    const reason = window.prompt(
      `Block "${user.full_name}" (${user.email})?\n\n` +
        "They will be signed out and blocked from cloud sign-in. On-device Guard " +
        "protection keeps running. The reason is stored in the audit log.",
      user.blocked_reason || ""
    );
    if (reason === null) return;
    if (reason.trim().length < 3) {
      setError("A block reason of at least 3 characters is required.");
      return;
    }
    setError("");
    setUserNotice("");
    setUserActionBusy(user.id);
    try {
      await apiFetch(
        `/admin/users/${user.id}/block`,
        { method: "POST", body: JSON.stringify({ reason: reason.trim() }) },
        token
      );
      setUserNotice(
        `Blocked ${user.email}. Cloud access is revoked; on-device Guard protection continues.`
      );
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to block user");
    } finally {
      setUserActionBusy("");
    }
  }

  async function unblockUser(user: AdminUser) {
    if (!isAdmin || userActionBusy) return;
    setError("");
    setUserNotice("");
    setUserActionBusy(user.id);
    try {
      await apiFetch(`/admin/users/${user.id}/unblock`, { method: "POST" }, token);
      setUserNotice(`Unblocked ${user.email}.`);
      await loadAllData(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to unblock user");
    } finally {
      setUserActionBusy("");
    }
  }

  async function publishAppRelease(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    const versionCode = Number(releaseForm.version_code);
    const minSupported = Number(
      releaseForm.min_supported_version_code || releaseForm.version_code
    );
    const sizeBytes = releaseForm.size_bytes ? Number(releaseForm.size_bytes) : null;
    if (!Number.isInteger(versionCode) || versionCode < 1) {
      setAppControlError("Version code must be a positive integer.");
      return;
    }
    if (!Number.isInteger(minSupported) || minSupported < 1 || minSupported > versionCode) {
      setAppControlError("Minimum supported version must be between 1 and the version code.");
      return;
    }
    if (!releaseForm.version_name.trim() || !releaseForm.apk_url.trim()) {
      setAppControlError("Version name and APK URL are required.");
      return;
    }
    setAppControlError("");
    setAppControlNotice("");
    setAppControlBusy("release:publish");
    try {
      await apiFetch<AppRelease>(
        "/admin/app/releases",
        {
          method: "POST",
          body: JSON.stringify({
            platform: "android",
            version_code: versionCode,
            version_name: releaseForm.version_name.trim(),
            min_supported_version_code: minSupported,
            apk_url: releaseForm.apk_url.trim(),
            sha256: releaseForm.sha256.trim() || null,
            size_bytes: sizeBytes,
            release_notes: releaseForm.release_notes.trim(),
            is_active: true,
          }),
        },
        token
      );
      setAppControlNotice(
        `Published v${releaseForm.version_name.trim()} (code ${versionCode}). Devices receive it through update checks and push.`
      );
      setReleaseForm((current) => ({
        ...current,
        version_code: "",
        version_name: "",
        min_supported_version_code: "",
        apk_url: "",
        sha256: "",
        size_bytes: "",
        release_notes: "",
      }));
      await loadAllData(token);
    } catch (err) {
      setAppControlError(err instanceof Error ? err.message : "Failed to publish release");
    } finally {
      setAppControlBusy("");
    }
  }

  async function toggleAppRelease(release: AppRelease) {
    if (!isAdmin) return;
    setAppControlError("");
    setAppControlBusy(`release:${release.id}`);
    try {
      await apiFetch<AppRelease>(
        `/admin/app/releases/${release.id}`,
        { method: "PATCH", body: JSON.stringify({ is_active: !release.is_active }) },
        token
      );
      setAppReleases((current) =>
        current.map((item) =>
          item.id === release.id ? { ...item, is_active: !release.is_active } : item
        )
      );
      setAppControlNotice(
        `${release.is_active ? "Deactivated" : "Activated"} Android release v${release.version_name}.`
      );
    } catch (err) {
      setAppControlError(err instanceof Error ? err.message : "Failed to update release");
    } finally {
      setAppControlBusy("");
    }
  }

  async function saveAppConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    const pollMinutes = Number(configForm.command_poll_minutes);
    if (!Number.isFinite(pollMinutes) || pollMinutes < 5 || pollMinutes > 60) {
      setAppControlError("Command poll interval must be between 5 and 60 minutes.");
      return;
    }
    setAppControlError("");
    setAppControlNotice("");
    setAppControlBusy("config");
    try {
      const result = await apiFetch<{ values: AppConfigValues }>(
        "/admin/app/config",
        {
          method: "PATCH",
          body: JSON.stringify({
            values: {
              admin_messages_enabled: configForm.admin_messages_enabled,
              photo_capture_default: configForm.photo_capture_default,
              command_poll_minutes: Math.round(pollMinutes),
              maintenance_banner: configForm.maintenance_banner.trim(),
              force_update_message: configForm.force_update_message.trim(),
            },
          }),
        },
        token
      );
      setAppConfig(result.values);
      setAppControlNotice("Remote app config updated. Devices pick it up on their next sync.");
    } catch (err) {
      setAppControlError(err instanceof Error ? err.message : "Failed to save app config");
    } finally {
      setAppControlBusy("");
    }
  }

  async function refreshAppUsage(days: string) {
    setUsageDays(days);
    setAppControlError("");
    setAppControlBusy("usage");
    try {
      const usage = await apiFetch<UsageOverview>(
        `/admin/usage/overview?days=${encodeURIComponent(days)}`,
        {},
        token
      );
      setAppUsage(usage);
    } catch (err) {
      setAppControlError(err instanceof Error ? err.message : "Failed to load usage analytics");
    } finally {
      setAppControlBusy("");
    }
  }

  async function sendAdminPush(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    if (!notifyForm.title.trim() || !notifyForm.body.trim()) {
      setAppControlError("Notification title and body are required.");
      return;
    }
    if (notifyForm.target_type !== "all" && !notifyForm.target_id) {
      setAppControlError("Select a target user or device.");
      return;
    }
    setAppControlError("");
    setAppControlNotice("");
    setAppControlBusy("notify");
    try {
      const result = await apiFetch<NotificationSendResult>(
        "/admin/notifications/send",
        {
          method: "POST",
          body: JSON.stringify({
            target_type: notifyForm.target_type,
            target_id: notifyForm.target_type === "all" ? undefined : notifyForm.target_id,
            title: notifyForm.title.trim(),
            body: notifyForm.body.trim(),
            data: {},
            high_priority: notifyForm.high_priority,
          }),
        },
        token
      );
      setAppControlNotice(
        `Queued for ${result.recipients} recipient${result.recipients === 1 ? "" : "s"}. ` +
          `Push sent ${result.push.sent}, failed ${result.push.failed}, skipped ${result.push.skipped}. ` +
          (result.fcm_configured
            ? "FCM is configured."
            : "FCM is not configured on the backend; devices receive it on their next inbox sync.")
      );
      setNotifyForm((current) => ({ ...current, title: "", body: "" }));
      await loadAllData(token);
    } catch (err) {
      setAppControlError(err instanceof Error ? err.message : "Failed to send notification");
    } finally {
      setAppControlBusy("");
    }
  }

  async function refreshLiveMap() {
    try {
      const live = await apiFetch<LiveMapResponse>("/admin/guard/live-map", {}, token);
      setLiveMap(live);
    } catch {
      // Polling refresh is best-effort; manual Refresh reports errors.
    }
  }

  async function refreshCaseFiles() {
    try {
      const files = await apiFetch<CaseFileListItem[]>("/admin/case-files?limit=200", {}, token);
      setCaseFiles(files);
    } catch {
      // Polling refresh is best-effort; manual Refresh reports errors.
    }
  }

  function selectIncident(incident: AdminIncident) {
    setSelectedIncident(incident);
    setAiAssessment(null);
    setAiAssessmentError("");
    setAiSummaryNotice("");
    setReviewDecision(defaultReviewDecision(incident.status));
    setReviewNotes("");
    setTab("incidents");
  }

  function openIncidentById(incidentId: string) {
    const incident = incidents.find((item) => item.id === incidentId);
    if (!incident) {
      setTab("incidents");
      return;
    }
    selectIncident(incident);
  }

  async function openCaseFile(incidentId: string) {
    setTab("casefiles");
    setCaseFileLoading(true);
    setCaseFileError("");
    setCaseFileNotice("");
    try {
      const detail = await apiFetch<CaseFileDetail>(
        `/admin/incidents/${incidentId}/case-file`,
        {},
        token
      );
      setSelectedCaseFile(detail);
    } catch (err) {
      setCaseFileError(err instanceof Error ? err.message : "Failed to load case file");
      setSelectedCaseFile(null);
    } finally {
      setCaseFileLoading(false);
    }
  }

  async function copyCaseFileText() {
    const text = selectedCaseFile?.draft_text;
    if (!text) {
      setCaseFileError("No draft text available to copy yet.");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCaseFileNotice("GD draft copied. Paste it into the Online GD form or print it for the Thana.");
    } catch {
      setCaseFileError("Clipboard unavailable. Use Download PDF instead.");
    }
  }

  async function regenerateCaseFile(incidentId: string) {
    setCaseFileError("");
    setCaseFileNotice("");
    try {
      const before =
        selectedCaseFile?.incident_id === incidentId
          ? selectedCaseFile
          : await apiFetch<CaseFileDetail>(
              `/admin/incidents/${incidentId}/case-file`,
              {},
              token
            );
      const beforeVersion = before?.draft_version ?? 0;
      await apiFetch(`/admin/case-files/${incidentId}/regenerate`, { method: "POST" }, token);
      setCaseFileNotice("AI enhancement queued. Checking for the new draft...");

      for (let attempt = 0; attempt < 6; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        const detail = await apiFetch<CaseFileDetail>(
          `/admin/incidents/${incidentId}/case-file`,
          {},
          token
        );
        if ((detail.draft_version ?? 0) > beforeVersion) {
          setSelectedCaseFile(detail);
          setCaseFileNotice(
            detail.draft_source === "backend_ai"
              ? "AI-enhanced case file is ready."
              : "Case file refreshed with the deterministic fallback."
          );
          await refreshCaseFiles();
          return;
        }
      }

      setCaseFileNotice(
        "AI enhancement is still processing. Use Refresh case file to check again."
      );
      await refreshCaseFiles();
    } catch (err) {
      setCaseFileError(err instanceof Error ? err.message : "Failed to queue regeneration");
    }
  }

  function openCommandComposer(
    deviceId: string,
    command:
      | "request_checkin"
      | "request_location_ping"
      | "sync_now"
      | "engage_lockdown"
      | "end_lockdown"
      | "stop_siren"
  ) {
    setTab("guard");
    setCommandDeviceId(deviceId || guardDevices[0]?.id || "");
    setCommandType(command);
    setCommandReason("");
    setCommandExpiry("15");
    setCommandError("");
    setCommandNotice("");
    setCommandConfirmOpen(false);
    setCommandComposerOpen(true);
    window.setTimeout(() => {
      document
        .getElementById("guard-command-composer")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 250);
  }

  function openGuardDevice(deviceId: string) {
    setTab("guard");
    setGuardView("lockdown");
    setCommandDeviceId(deviceId);
  }

  function reviewGuardCommand(e: React.FormEvent) {
    e.preventDefault();
    setCommandError("");
    setCommandNotice("");
    if (!commandDeviceId) {
      setCommandError("Select a Guard device.");
      return;
    }
    if (commandReason.trim().length < 3) {
      setCommandError("A reason of at least 3 characters is required.");
      return;
    }
    const expiry = Number(commandExpiry);
    if (!Number.isFinite(expiry) || expiry < 1 || expiry > 1440) {
      setCommandError("Expiry must be between 1 and 1440 minutes.");
      return;
    }
    setCommandConfirmOpen(true);
  }

  async function submitGuardCommand() {
    setCommandBusy(true);
    setCommandError("");
    try {
      const res = await apiFetch<GuardCommandCreateResponse>(
        "/admin/guard/commands",
        {
          method: "POST",
          body: JSON.stringify({
            device_id: commandDeviceId,
            command: commandType,
            reason: commandReason.trim(),
            expires_in_minutes: Number(commandExpiry),
          }),
        },
        token
      );
      setCommandConfirmOpen(false);
      setCommandComposerOpen(false);
      setCommandNotice(res.note || "Command queued for the next device telemetry sync.");
      setCommandReason("");
      await loadAllData(token);
    } catch (err) {
      setCommandConfirmOpen(false);
      setCommandError(err instanceof Error ? err.message : "Failed to queue command");
    } finally {
      setCommandBusy(false);
    }
  }

  async function cancelGuardCommand(commandId: string) {
    setCommandError("");
    try {
      await apiFetch(`/admin/guard/commands/${commandId}/cancel`, { method: "POST" }, token);
      const cmds = await apiFetch<GuardCommand[]>(
        "/admin/guard/commands?limit=50",
        {},
        token
      );
      setCommands(cmds);
    } catch (err) {
      setCommandError(err instanceof Error ? err.message : "Failed to cancel command");
    }
  }

  if (!token) {
    if (autoLoginPending) {
      return (
        <main className="dashboard-bg relative flex min-h-screen items-center justify-center overflow-hidden p-6">
          <div className="flex items-center gap-3 panel px-6 py-5 text-sm text-[#5F6862]">
            <RefreshCw className="h-4 w-4 animate-spin text-[#4E6351]" />
            Opening development console...
          </div>
        </main>
      );
    }
    return (
      <main className="relative flex min-h-screen items-center justify-center overflow-hidden p-6">
        <div className="pointer-events-none fixed inset-0 z-0">
          <AnimatedGradient
            config={{
              preset: "custom",
              color1: theme === "dark" ? "#0B100C" : "#7B9372",
              color2: theme === "dark" ? "#263428" : "#DCE2D8",
              color3: theme === "dark" ? "#050706" : "#4E6148",
              rotation: -35,
              proportion: 55,
              scale: 0.45,
              speed: 14,
              distortion: 8,
              swirl: 55,
              swirlIterations: 6,
              softness: 100,
              shape: "Edge",
              shapeSize: 40,
            }}
            noise={{ opacity: 0.12, scale: 1 }}
          />
        </div>
        <div className="relative z-10 w-full max-w-md panel p-8 shadow-2xl">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#5F7562]/15 text-[#4E6351]">
              <Shield className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold text-[#1F2421]">Guardian AI Console</h1>
              <p className="text-xs text-[#5F6862]">Reviewer & Administration Portal</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="mb-1 block text-xs text-[#5F6862]">Reviewer / Admin Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="field px-4 py-3 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#5F6862]">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                placeholder="Enter reviewer password"
                className="field px-4 py-3 text-sm"
              />
            </div>
            {authError && (
              <p className="rounded-lg bg-[#B94444]/10 p-3 text-xs text-[#9E3B3B]">{authError}</p>
            )}
            <button
              type="submit"
              className="btn-primary w-full py-3 text-sm"
            >
              Sign In to Admin Console
            </button>
          </form>
        </div>
      </main>
    );
  }

  const filteredGuardEvents =
    guardDeviceFilter === "all"
      ? guardEvents
      : guardEvents.filter((event) => event.device_id === guardDeviceFilter);

  const emergencies = liveMap?.emergencies ?? [];
  const isAdmin = role === "admin";
  const usageDaily = appUsage?.daily ?? [];
  const usageDailyMax = Math.max(
    1,
    ...usageDaily.map((item) => Math.max(item.active_users, item.sessions))
  );

  async function toggleAutopilot() {
    if (!isAdmin || autopilotBusy) return;
    setAutopilotBusy(true);
    setAutopilotError("");
    setAutopilotNotice("");
    try {
      const path = autopilotStatus?.armed
        ? "/admin/autopilot/disengage"
        : "/admin/autopilot/engage";
      const status = await apiFetch<AutopilotStatus>(path, { method: "POST" }, token);
      setAutopilotStatus(status);
      if (status.armed) {
        setAutopilotPaused(false);
        setTab("overview");
        setAutopilotNotice("Autopilot is on duty. Watch mode is cycling the tabs.");
      } else {
        setAutopilotNotice("Control returned. Review the handover in the activity feed.");
        loadAllData(token);
      }
    } catch (err) {
      setAutopilotError(err instanceof Error ? err.message : "Autopilot request failed.");
    } finally {
      setAutopilotBusy(false);
    }
  }

  const filteredCommands =
    commandStatusFilter === "all"
      ? commands
      : commands.filter((command) => command.status === commandStatusFilter);
  const filteredCaseFiles =
    caseFileStatusFilter === "all"
      ? caseFiles
      : caseFiles.filter((file) => file.incident_status === caseFileStatusFilter);
  const caseFilePayload = (selectedCaseFile?.structured_payload || {}) as CaseFilePayload;
  const deviceLabel = (deviceId: string) =>
    guardDevices.find((device) => device.id === deviceId)?.label ||
    liveMap?.devices.find((device) => device.id === deviceId)?.label ||
    deviceId.slice(0, 8);
  const commandStatusTone = (status: string) =>
    status === "acknowledged"
      ? { dot: "bg-[#5F7562]", text: "text-[#4E6351]" }
      : status === "delivered"
        ? { dot: "border border-[#5F7562] bg-transparent", text: "text-[#4E6351]" }
        : status === "failed" || status === "expired"
          ? { dot: "bg-[#B94444]", text: "text-[#9E3B3B]" }
          : { dot: "bg-[#1F2421]/25", text: "text-[#5F6862]" };
  const caseFileStatusClass = (status: string) =>
    status === "ai_enhanced"
      ? "bg-[#5F7562]/15 text-[#4E6351]"
      : status === "on_device_draft" || status === "manual_draft"
        ? "bg-[#B58234]/15 text-[#8C6226]"
        : "bg-[#1F2421]/[0.05] text-[#5F6862]";

  const navItems: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "overview", label: "Overview", icon: <Activity className="h-4 w-4" /> },
    { id: "command", label: "AI Command Center", icon: <BrainCircuit className="h-4 w-4" /> },
    { id: "incidents", label: "Incident Review", icon: <FileWarning className="h-4 w-4" /> },
    { id: "guard", label: "Guard Devices", icon: <Smartphone className="h-4 w-4" /> },
    { id: "live", label: "Live Map", icon: <Map className="h-4 w-4" /> },
    { id: "logs", label: "Tester Logs", icon: <ScrollText className="h-4 w-4" /> },
    { id: "casefiles", label: "Case Files", icon: <FileText className="h-4 w-4" /> },
    { id: "users", label: "Users & Roles", icon: <Users className="h-4 w-4" /> },
    { id: "appcontrol", label: "App Control", icon: <Bell className="h-4 w-4" /> },
    { id: "knowledge", label: "Knowledge Base", icon: <BookOpen className="h-4 w-4" /> },
    { id: "monitoring", label: "AI & ML Monitor", icon: <Cpu className="h-4 w-4" /> },
    { id: "audit", label: "Audit Logs", icon: <Lock className="h-4 w-4" /> },
  ];
  const primaryNav = navItems.slice(0, 6);
  const systemNav = navItems.slice(6);

  return (
    <div className="relative flex min-h-screen overflow-hidden text-[#1F2421]">
      <div className="pointer-events-none fixed inset-0 z-0">
        <AnimatedGradient
          config={{
            preset: "custom",
            color1: theme === "dark" ? "#0B100C" : "#7B9372",
            color2: theme === "dark" ? "#263428" : "#DCE2D8",
            color3: theme === "dark" ? "#050706" : "#4E6148",
            rotation: -35,
            proportion: 55,
            scale: 0.45,
            speed: 14,
            distortion: 8,
            swirl: 55,
            swirlIterations: 6,
            softness: 100,
            shape: "Edge",
            shapeSize: 40,
          }}
          noise={{ opacity: 0.12, scale: 1 }}
        />
      </div>
      <div className="ambient-grid pointer-events-none fixed inset-0 z-0 opacity-40" />

      <aside
        className={`sidebar-panel fixed inset-y-4 left-4 z-30 hidden flex-col items-center py-4 transition-all duration-200 md:flex ${
          railExpanded ? "w-60 items-stretch px-4 rounded-3xl" : "w-[60px] rounded-full px-2"
        }`}
      >
        <div className={`flex items-center ${railExpanded ? "justify-between px-1" : "flex-col gap-2"} mb-4`}>
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/20 text-white ring-1 ring-white/35 shadow-sm">
              <Shield className="h-5 w-5" />
            </div>
            {railExpanded && (
              <div>
                <p className="text-sm font-semibold tracking-tight text-white">Guardian AI</p>
                <p className="text-[10px] uppercase tracking-[0.16em] text-white/65">Command center</p>
              </div>
            )}
          </div>
          <button
            onClick={() => setRailExpanded((prev) => !prev)}
            title={railExpanded ? "Collapse sidebar" : "Expand sidebar"}
            aria-label={railExpanded ? "Collapse sidebar" : "Expand sidebar"}
            className="flex h-7 w-7 items-center justify-center rounded-full text-white/75 transition hover:bg-white/15 hover:text-white"
          >
            {railExpanded ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </div>

        <nav className="flex-1 space-y-2 overflow-y-auto py-1">
          <div className="space-y-1.5">
            {primaryNav.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                title={item.label}
                className={`group relative flex items-center transition ${
                  railExpanded
                    ? "w-full gap-3 rounded-full px-3 py-2 text-xs"
                    : "mx-auto h-9 w-9 justify-center rounded-full"
                } ${
                  tab === item.id
                    ? "bg-white/25 font-semibold text-white ring-1 ring-white/45 shadow-sm"
                    : "text-white/75 hover:bg-white/15 hover:text-white"
                }`}
              >
                {item.icon}
                {railExpanded && <span className="truncate">{item.label}</span>}
              </button>
            ))}
          </div>
          <div className="mx-auto my-2 h-px w-7 bg-white/20" />
          <div className="space-y-1.5">
            {systemNav.map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                title={item.label}
                className={`group relative flex items-center transition ${
                  railExpanded
                    ? "w-full gap-3 rounded-full px-3 py-2 text-xs"
                    : "mx-auto h-9 w-9 justify-center rounded-full"
                } ${
                  tab === item.id
                    ? "bg-white/25 font-semibold text-white ring-1 ring-white/45 shadow-sm"
                    : "text-white/75 hover:bg-white/15 hover:text-white"
                }`}
              >
                {item.icon}
                {railExpanded && <span className="truncate">{item.label}</span>}
              </button>
            ))}
          </div>
        </nav>

        <div className={`mt-3 flex ${railExpanded ? "items-center justify-between px-2" : "flex-col items-center gap-2"}`}>
          <div
            title={`Live sync every 12s • Signed in as ${role || "reviewer"}`}
            className="flex items-center gap-2 text-[11px] text-white/80"
          >
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-55" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-white" />
            </span>
            {railExpanded && <span>Live sync • {role || "reviewer"}</span>}
          </div>
          <button
            onClick={handleLogout}
            title="Sign Out"
            aria-label="Sign Out"
            className={`flex items-center justify-center rounded-full text-white/75 transition hover:bg-red-500/25 hover:text-white ${
              railExpanded ? "gap-1.5 px-3 py-1.5 text-xs" : "h-9 w-9"
            }`}
          >
            <LogOut className="h-4 w-4" />
            {railExpanded && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      <main
        className={`relative z-10 flex-1 p-4 transition-all duration-200 md:py-5 md:pr-6 ${
          railExpanded ? "md:pl-[17rem]" : "md:pl-[5.75rem]"
        }`}
      >
        {SHOW_LIVE_EMERGENCY_ALERTS && emergencies.length > 0 && (
          <div className="sticky top-3 z-40 mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#B94444]/30 bg-[#FDF3F3]/85 px-4 py-3 text-[#7A2727] shadow-lg backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <span className="relative flex h-3 w-3">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
              </span>
              <div>
                <p className="text-sm font-semibold text-[#7A2727]">
                  {emergencies.length} active Guard {emergencies.length === 1 ? "emergency" : "emergencies"}
                </p>
                <p className="text-xs text-[#8C2F2F]/85">
                  {emergencies
                    .slice(0, 2)
                    .map((emergency) => `${emergency.title} (${emergency.device_label || "device"})`)
                    .join(" • ")}
                  {emergencies.length > 2 ? ` • +${emergencies.length - 2} more` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setTab("live")}
                className="rounded-lg border border-red-400/50 bg-[#B94444]/15 px-3 py-1.5 text-xs font-semibold text-[#7A2727] hover:bg-red-500/30"
              >
                Open live map
              </button>
              <button
                onClick={() => openCaseFile(emergencies[0].incident_id)}
                className="rounded-lg bg-red-500 px-3 py-1.5 text-xs font-semibold text-white hover:brightness-110"
              >
                View case file
              </button>
            </div>
          </div>
        )}
        <header className="mb-6">
          <div className="smoked-glass flex w-full flex-wrap items-center justify-between gap-3 rounded-full px-5 py-2.5 text-white">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-300" />
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/80">
                  Guardian AI
                </span>
              </div>
              <span className="h-3.5 w-px bg-white/25" />
              <h1 className="text-sm font-semibold tracking-tight text-white">
                {navItems.find((n) => n.id === tab)?.label}
              </h1>
              <span className="hidden h-3.5 w-px bg-white/25 lg:inline-block" />
              <span className="hidden text-xs text-white/75 lg:inline">
                Live operations • Internal review only
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isAdmin ? (
                <button
                  onClick={toggleAutopilot}
                  disabled={autopilotBusy}
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium transition disabled:opacity-60 ${
                    autopilotStatus?.armed
                      ? "bg-[#5F7562] text-[#FAFBF9] hover:brightness-110"
                      : "bg-white/15 text-white hover:bg-white/25"
                  }`}
                  title={
                    autopilotStatus?.armed
                      ? "Autopilot is on duty. Click to resume control."
                      : "Hand the admin panel over to the AI autopilot."
                  }
                >
                  <Sparkles className="h-3 w-3" />
                  {autopilotStatus?.armed
                    ? `Autopilot · ${Math.max(
                        1,
                        Math.round(autopilotStatus.elapsed_seconds / 60)
                      )}m`
                    : "Hand over to AI"}
                </button>
              ) : (
                <span className="flex items-center gap-1.5 rounded-full bg-white/12 px-3 py-1 text-[11px] text-white/90">
                  <Sparkles className="h-3 w-3" />
                  AI copilot ready
                </span>
              )}
              <span className="hidden items-center gap-1.5 rounded-full bg-white/12 px-3 py-1 text-[11px] text-white/90 md:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
                {dashboard ? "Backend connected" : "Connecting..."}
              </span>
              <span className="hidden items-center gap-1.5 rounded-full bg-white/12 px-3 py-1 text-[11px] text-white/90 xl:flex">
                {guardDevices.filter((d) => d.online).length}/{guardDevices.length} online • {incidents.length} incidents
              </span>
              <button
                onClick={toggleTheme}
                className="flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/25"
                aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
                title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{theme === "dark" ? "Light" : "Dark"}</span>
              </button>
              <button
                onClick={() => setPaletteOpen(true)}
                className="flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-white/25"
                aria-label="Open command palette"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Search</span>
                <kbd className="hidden rounded-full bg-white/15 px-1.5 py-0.5 text-[9px] text-white/80 sm:inline">
                  Ctrl K
                </kbd>
              </button>
              <button
                onClick={() => loadAllData(token)}
                disabled={loading}
                className="btn-primary px-4 py-1.5 text-xs disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                Refresh
              </button>
            </div>
          </div>
        </header>

        {autopilotNotice && (
          <div className="mb-4 rounded-xl border border-[#5F7562]/30 bg-[#5F7562]/[0.08] px-4 py-2.5 text-xs text-[#4E6351]">
            {autopilotNotice}
          </div>
        )}
        {autopilotError && (
          <div className="mb-4 rounded-xl border border-[#B94444]/30 bg-[#B94444]/10 px-4 py-2.5 text-xs text-[#9E3B3B]">
            {autopilotError}
          </div>
        )}

        {isAdmin && autopilotStatus?.armed && (
          <AutopilotHUD
            token={token}
            status={autopilotStatus}
            focus={navItems.find((n) => n.id === tab)?.label ?? "Overview"}
            paused={autopilotPaused}
            busy={autopilotBusy}
            onDisarm={toggleAutopilot}
          />
        )}

        <div className="mb-5 flex gap-2 overflow-x-auto md:hidden">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs ${
                tab === item.id ? "bg-[#5F7562] font-semibold text-[#FAFBF9]" : "bg-white/75 text-[#5F6862]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-6 rounded-xl border border-red-500/30 bg-[#B94444]/10 p-4 text-sm text-[#8C2F2F]">
            {error}
          </div>
        )}

        {tab === "overview" && dashboard && (
          <OverviewDashboard
            dashboard={dashboard}
            incidents={incidents}
            guardDevices={guardDevices}
            guardEvents={guardEvents}
            monitoring={monitoring}
            caseFiles={caseFiles}
            commands={commands}
            auditLogs={auditLogs}
            activeEmergencies={emergencies.length}
            token={token}
            onNavigate={setTab}
            onOpenCaseFile={openCaseFile}
          />
        )}

        {tab === "command" && (
          <div className="space-y-6">
            <CommandCenter
              incidents={incidents}
              guardDevices={guardDevices}
              guardEvents={guardEvents}
              caseFiles={caseFiles}
              monitoring={monitoring}
              liveMap={liveMap}
              commands={commands}
              token={token}
              onOpenIncident={selectIncident}
              onOpenCaseFile={openCaseFile}
              onNavigate={setTab}
              onRefresh={() => loadAllData(token)}
            />
            <AutopilotPanel
              token={token}
              isAdmin={isAdmin}
              status={autopilotStatus}
              busy={autopilotBusy}
              onToggleArm={toggleAutopilot}
              onRefresh={() => {
                void refreshAutopilotStatus(token);
              }}
            />
          </div>
        )}

        {tab === "incidents" && (
          <div className="space-y-6">
            <div className="grid items-start gap-5 xl:grid-cols-[1.15fr_1fr]">
              <section className="panel p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <FileWarning className="h-4 w-4 text-[#4E6351]" /> Incident queue
                  </h2>
                  <span className="badge">{incidentQueue.length} shown</span>
                </div>

                <div className="relative mt-3">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#78817B]" />
                  <input
                    value={incidentQuery}
                    onChange={(e) => setIncidentQuery(e.target.value)}
                    placeholder="Search incidents, devices, IMEI…"
                    className="field w-full py-2 pl-9 pr-3 text-xs"
                  />
                </div>

                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(
                    [
                      ["all", "All", incidentCounts.all],
                      ["active", "Active", incidentCounts.active],
                      ["review", "Review", incidentCounts.review],
                      ["closed", "Closed", incidentCounts.closed],
                    ] as const
                  ).map(([value, label, count]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setIncidentFilter(value)}
                      className={`rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition ${
                        incidentFilter === value
                          ? "bg-[#5F7562] text-white shadow-sm"
                          : "bg-white/55 text-[#5F6862] hover:bg-white/80"
                      }`}
                    >
                      {label} <span className="opacity-70">{count}</span>
                    </button>
                  ))}
                </div>

                <div className="mt-3 space-y-2 xl:max-h-[calc(100vh-360px)] xl:overflow-y-auto xl:pr-1">
                  {incidentQueue.length === 0 ? (
                    <div className="rounded-xl border border-[#1F2421]/[0.08] bg-white/45 p-6 text-center text-xs text-[#78817B]">
                      No incidents match this filter.
                    </div>
                  ) : (
                    incidentQueue.map((inc) => {
                      const tone = incidentTone(inc.status);
                      const isActive = selectedIncident?.id === inc.id;
                      return (
                        <div
                          key={inc.id}
                          className={`flex items-stretch rounded-xl border transition ${
                            isActive
                              ? "border-[#5F7562] bg-[#5F7562]/[0.10]"
                              : "border-[#1F2421]/[0.08] bg-white/60 hover:border-[#1F2421]/[0.14]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => selectIncident(inc)}
                            className="min-w-0 flex-1 rounded-l-xl p-3 text-left"
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ background: tone.color }}
                              />
                              <span className="min-w-0 flex-1 truncate text-sm font-semibold text-[#1F2421]">
                                {inc.title}
                              </span>
                              <span
                                className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                                style={{ color: tone.color, background: tone.bg }}
                              >
                                {tone.label}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-4 text-[10px] text-[#78817B]">
                              <span>{inc.category.replace(/_/g, " ")}</span>
                              <span>
                                {inc.device_name ||
                                  `${inc.device_brand || ""} ${inc.device_model || ""}`.trim() ||
                                  "No device"}
                              </span>
                              <span>{relativeAge(inc.occurred_at)}</span>
                              {inc.missing_fields.length > 0 && (
                                <span className="rounded bg-[#B58A42]/10 px-1.5 py-0.5 text-[#8C6226]">
                                  {inc.missing_fields.length} missing
                                </span>
                              )}
                              {!inc.has_case_file && (
                                <span className="rounded bg-[#B8764C]/10 px-1.5 py-0.5 text-[#9A5B34]">
                                  No GD
                                </span>
                              )}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => openCaseFile(inc.id)}
                            title={inc.has_case_file ? "Open GD case file" : "Create GD case file"}
                            className={`m-1.5 grid w-9 shrink-0 place-items-center self-start rounded-lg border transition ${
                              inc.has_case_file
                                ? "border-[#5F7562]/30 bg-[#5F7562]/12 text-[#4E6351] hover:bg-[#5F7562]/20"
                                : "border-dashed border-[#1F2421]/[0.14] text-[#78817B] hover:border-[#5F7562]/35 hover:text-[#4E6351]"
                            }`}
                          >
                            <FileText className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <div className="panel p-5 xl:sticky xl:top-24">
                {selectedIncident ? (
                  <div>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-base font-semibold">
                            {selectedIncident.title}
                          </h2>
                          <span
                            className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                            style={{
                              color: incidentTone(selectedIncident.status).color,
                              background: incidentTone(selectedIncident.status).bg,
                            }}
                          >
                            {incidentTone(selectedIncident.status).label}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[#78817B]">
                          {selectedIncident.category.replace(/_/g, " ")} •{" "}
                          {selectedIncident.device_name || "No device"} •{" "}
                          {relativeAge(selectedIncident.occurred_at)}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => openCaseFile(selectedIncident.id)}
                          className="btn-ghost px-2.5 py-1.5 text-[10px]"
                        >
                          <FileText className="h-3 w-3" /> Case file
                        </button>
                        <button
                          type="button"
                          onClick={runAiAssessment}
                          disabled={aiAssessmentBusy}
                          className="btn-ghost px-2.5 py-1.5 text-[10px] disabled:opacity-50"
                        >
                          <Sparkles className="h-3 w-3" />
                          {aiAssessmentBusy ? "Assessing…" : "Assess"}
                        </button>
                        <button
                          type="button"
                          onClick={generateAiSummary}
                          disabled={aiSummaryBusy}
                          className="btn-ghost px-2.5 py-1.5 text-[10px] disabled:opacity-50"
                        >
                          <Sparkles className="h-3 w-3" />
                          {aiSummaryBusy ? "Summarising…" : "Summary"}
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 rounded-xl border border-[#1F2421]/[0.07] bg-white/55 p-3">
                      {aiAssessment ? (
                        <div>
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[#5F6862]">GD readiness</span>
                            <span className="font-semibold text-[#1F2421]">
                              {aiAssessment.gd_readiness_score}/100
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#1F2421]/[0.06]">
                            <div
                              className="bar-grow h-full rounded-full bg-[#5F7562]"
                              style={{ width: `${aiAssessment.gd_readiness_score}%` }}
                            />
                          </div>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {aiAssessment.missing_information.length === 0 ? (
                              <span className="rounded-full bg-[#5F7562]/10 px-2 py-0.5 text-[9px] font-medium text-[#4E6351]">
                                No missing filing information
                              </span>
                            ) : (
                              <>
                                <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[#8C6226]">
                                  Missing
                                </span>
                                {aiAssessment.missing_information.slice(0, 3).map((item) => (
                                  <span
                                    key={item}
                                    className="rounded-full bg-[#B58A42]/10 px-2 py-0.5 text-[9px] text-[#8C6226]"
                                  >
                                    {item}
                                  </span>
                                ))}
                                {aiAssessment.missing_information.length > 3 && (
                                  <span className="text-[9px] font-medium text-[#8C6226]">
                                    +{aiAssessment.missing_information.length - 3} more
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                          <p className="mt-2 text-[10px] font-medium text-[#4E6351]">
                            {aiAssessment.recommended_next_action}
                          </p>
                        </div>
                      ) : (
                        <p className="text-[10px] text-[#78817B]">
                          {aiAssessmentBusy
                            ? "Assessing readiness…"
                            : "No readiness check yet — press Assess for the score and missing filing info."}
                        </p>
                      )}
                      {aiAssessmentError && (
                        <p className="mt-2 text-[10px] text-[#9E3B3B]">{aiAssessmentError}</p>
                      )}
                    </div>

                    {selectedIncident.ai_summary && (
                      <div className="mt-2 rounded-xl border border-[#1F2421]/[0.07] bg-white/55 p-3">
                        <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[#4E6351]">
                          AI summary
                        </p>
                        <p className="mt-1 max-h-24 overflow-y-auto text-[11px] leading-relaxed text-[#2C322E]">
                          {selectedIncident.ai_summary}
                        </p>
                      </div>
                    )}
                    {aiSummaryNotice && (
                      <p className="mt-2 text-[10px] text-[#78817B]">{aiSummaryNotice}</p>
                    )}

                    <form onSubmit={submitReview} className="mt-4 space-y-3">
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                          Decision
                        </p>
                        {allowedReviewDecisions(selectedIncident.status).length === 0 ? (
                          <p className="mt-1.5 rounded-lg border border-[#1F2421]/[0.08] bg-white/55 px-2.5 py-2 text-[11px] text-[#78817B]">
                            No further review transitions for this status.
                          </p>
                        ) : (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {allowedReviewDecisions(selectedIncident.status).map((decision) => (
                              <button
                                type="button"
                                key={decision}
                                onClick={() => setReviewDecision(decision)}
                                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                                  reviewDecision === decision
                                    ? "border-[#5F7562] bg-[#5F7562] text-[#FAFBF9]"
                                    : "border-[#1F2421]/[0.09] bg-white/60 text-[#5F6862] hover:border-[#5F7562]/35 hover:text-[#1F2421]"
                                }`}
                              >
                                {REVIEW_DECISION_LABELS[decision] ?? decision}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <textarea
                        value={reviewNotes}
                        onChange={(e) => setReviewNotes(e.target.value)}
                        required
                        rows={2}
                        placeholder="Reason or guidance for the owner (required)…"
                        className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-2.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={
                          reviewBusy ||
                          allowedReviewDecisions(selectedIncident.status).length === 0 ||
                          !reviewNotes.trim()
                        }
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#5F7562] py-2 text-xs font-semibold text-[#FAFBF9] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {reviewBusy ? "Saving…" : "Save decision"}
                      </button>
                    </form>
                  </div>
                ) : (
                  <div className="py-6 text-center">
                    <FileWarning className="mx-auto h-6 w-6 text-[#78817B]" />
                    <p className="mt-2 text-xs font-medium text-[#1F2421]">Select an incident</p>
                    <p className="mt-0.5 text-[10px] text-[#78817B]">
                      Pick a row to review, assess readiness, and record a decision.
                    </p>
                  </div>
                )}
              </div>
            </div>
            {selectedIncident && (
              <IncidentAgentDossier
                incidentId={selectedIncident.id}
                token={token}
                onOpenCaseFile={openCaseFile}
              />
            )}
          </div>
        )}

        {tab === "users" && (
          <div className="panel p-5">
            {userNotice && (
              <p className="mb-3 rounded-lg border border-[#5F7562]/25 bg-[#5F7562]/[0.06] px-3 py-2 text-xs text-[#4E6351]">
                {userNotice}
              </p>
            )}
            {users.length === 0 ? (
              <p className="text-sm text-[#5F6862]">Admin role required to view user directory.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1F2421]/[0.08] text-[#5F6862]">
                    <tr>
                      <th className="py-2">Name</th>
                      <th className="py-2">Email</th>
                      <th className="py-2">Role</th>
                      <th className="py-2">Status</th>
                      <th className="py-2">Language</th>
                      <th className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {users.map((u) => (
                      <tr key={u.id}>
                        <td className="py-3 font-medium">{u.full_name}</td>
                        <td className="py-3 text-[#5F6862]">{u.email}</td>
                        <td className="py-3">
                          <span className="rounded bg-white/70 px-2 py-0.5 text-[#4E6351]">
                            {u.role}
                          </span>
                        </td>
                        <td className="py-3">
                          {u.is_active ? (
                            <span className="rounded bg-[#5F7562]/15 px-2 py-0.5 text-[10px] font-medium text-[#4E6351]">
                              Active
                            </span>
                          ) : (
                            <span
                              title={u.blocked_reason || "Blocked by administrator"}
                              className="rounded bg-[#B94444]/12 px-2 py-0.5 text-[10px] font-medium text-[#9E3B3B]"
                            >
                              Blocked
                            </span>
                          )}
                        </td>
                        <td className="py-3 uppercase">{u.preferred_language}</td>
                        <td className="py-3">
                          <div className="flex items-center gap-2">
                            <select
                              value={u.role}
                              disabled={!isAdmin || !u.is_active || userActionBusy === u.id}
                              onChange={(e) =>
                                updateUserRole(u.id, e.target.value as "user" | "reviewer" | "admin")
                              }
                              className="rounded-lg border border-[#1F2421]/[0.08] bg-white/65 px-2 py-1 text-xs disabled:opacity-50"
                            >
                              <option value="user">user</option>
                              <option value="reviewer">reviewer</option>
                              <option value="admin">admin</option>
                            </select>
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => (u.is_active ? blockUser(u) : unblockUser(u))}
                                disabled={userActionBusy === u.id}
                                title={
                                  u.is_active
                                    ? "Block cloud access (on-device Guard stays active)"
                                    : "Unblock account"
                                }
                                className={`grid h-7 w-7 place-items-center rounded-lg transition disabled:opacity-50 ${
                                  u.is_active
                                    ? "text-[#8C6226] hover:bg-[#B58234]/10"
                                    : "text-[#4E6351] hover:bg-[#5F7562]/10"
                                }`}
                              >
                                {u.is_active ? (
                                  <Ban className="h-3.5 w-3.5" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                type="button"
                                onClick={() => deleteUser(u)}
                                disabled={userActionBusy === u.id}
                                title="Delete user permanently"
                                className="grid h-7 w-7 place-items-center rounded-lg text-[#9E3B3B] transition hover:bg-[#B94444]/10 disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === "appcontrol" && (
          <div className="space-y-5">
            {appControlNotice && (
              <div className="rounded-xl border border-[#5F7562]/30 bg-[#5F7562]/10 p-4 text-sm text-[#4E6351]">
                {appControlNotice}
              </div>
            )}
            {appControlError && (
              <div className="rounded-xl border border-[#B94444]/30 bg-[#B94444]/[0.06] p-4 text-sm text-[#9E3B3B]">
                {appControlError}
              </div>
            )}

            {!isAdmin ? (
              <div className="panel p-8 text-center">
                <Bell className="mx-auto h-6 w-6 text-[#78817B]" />
                <p className="mt-2 text-sm font-medium">Admin role required</p>
                <p className="mt-1 text-xs text-[#5F6862]">
                  Push notifications, APK releases, remote config, and user blocking are
                  restricted to administrators. Reviewers can still watch usage from the
                  Overview tab.
                </p>
              </div>
            ) : (
              <>
                <div className="panel p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">App usage</h2>
                      <p className="text-xs text-[#5F6862]">
                        Privacy-light activity analytics from the Android app. No screen content
                        or keystrokes are collected.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={usageDays}
                        onChange={(e) => refreshAppUsage(e.target.value)}
                        className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-2.5 py-1.5 text-[11px]"
                      >
                        <option value="7">Last 7 days</option>
                        <option value="14">Last 14 days</option>
                        <option value="30">Last 30 days</option>
                        <option value="90">Last 90 days</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => refreshAppUsage(usageDays)}
                        disabled={appControlBusy === "usage"}
                        className="flex items-center gap-1.5 rounded-lg border border-[#1F2421]/[0.10] bg-white px-3 py-1.5 text-[11px] font-medium text-[#2C322E] hover:border-[#5F7562]/40 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${appControlBusy === "usage" ? "animate-spin" : ""}`}
                        />
                        Refresh
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
                    {[
                      { label: "Active users", value: appUsage?.active_users ?? 0 },
                      { label: "Sessions", value: appUsage?.sessions ?? 0 },
                      {
                        label: "Avg session",
                        value: appUsage?.avg_session_seconds
                          ? `${Math.round(appUsage.avg_session_seconds / 60)}m`
                          : "—",
                      },
                      { label: "Blocked users", value: appUsage?.blocked_users ?? 0 },
                      {
                        label: "Devices online",
                        value: `${appUsage?.device_online ?? 0}/${appUsage?.device_total ?? 0}`,
                      },
                      { label: "Push ready", value: appUsage?.push_ready_devices ?? 0 },
                    ].map((stat) => (
                      <div key={stat.label} className="rounded-xl bg-white/65 p-3">
                        <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                          {stat.label}
                        </p>
                        <p className="mt-1 font-mono text-lg tabular-nums text-[#1F2421]">
                          {stat.value}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 grid gap-4 lg:grid-cols-3">
                    <div className="lg:col-span-2">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                        Daily active users / sessions
                      </p>
                      {usageDaily.length ? (
                        <div className="mt-2 flex h-28 items-end gap-1.5">
                          {usageDaily.map((day) => (
                            <div
                              key={day.date}
                              className="group flex flex-1 flex-col items-center justify-end gap-0.5"
                              title={`${day.date}: ${day.active_users} users, ${day.sessions} sessions`}
                            >
                              <span
                                className="w-full rounded-t bg-[#5F7562]"
                                style={{ height: `${(day.sessions / usageDailyMax) * 70}%` }}
                              />
                              <span
                                className="w-full rounded-t bg-[#5F7562]/30"
                                style={{ height: `${(day.active_users / usageDailyMax) * 70}%` }}
                              />
                              <span className="text-[8px] text-[#A9AFA9]">
                                {day.date.slice(5)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-3 text-xs text-[#5F6862]">
                          No activity events yet. Devices start reporting after the next app
                          session.
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                        Top screens
                      </p>
                      {(appUsage?.top_screens ?? []).length === 0 ? (
                        <p className="text-xs text-[#5F6862]">No screen views yet.</p>
                      ) : (
                        appUsage?.top_screens.slice(0, 5).map((screen) => (
                          <div
                            key={screen.screen}
                            className="flex items-center justify-between rounded-lg bg-white/65 px-2.5 py-1.5 text-[11px]"
                          >
                            <span className="font-mono text-[#4E6351]">{screen.screen}</span>
                            <span className="tabular-nums text-[#5F6862]">{screen.count}</span>
                          </div>
                        ))
                      )}
                      <p className="pt-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                        Top features
                      </p>
                      {(appUsage?.top_features ?? []).slice(0, 3).map((feature) => (
                        <div
                          key={feature.feature}
                          className="flex items-center justify-between rounded-lg bg-white/65 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="font-mono text-[#4E6351]">{feature.feature}</span>
                          <span className="tabular-nums text-[#5F6862]">{feature.count}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="grid gap-5 xl:grid-cols-2">
                  <div className="panel p-5">
                    <h2 className="text-sm font-semibold">APK releases</h2>
                    <p className="text-xs text-[#5F6862]">
                      Publish a GitHub Release APK, then register it here. Devices below the
                      minimum supported code are force-prompted.
                    </p>
                    <div className="mt-3 space-y-2">
                      {appReleases.length === 0 ? (
                        <p className="text-xs text-[#5F6862]">No releases registered yet.</p>
                      ) : (
                        appReleases.slice(0, 6).map((release) => (
                          <div
                            key={release.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1F2421]/[0.07] bg-white/65 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-medium">
                                v{release.version_name}{" "}
                                <span className="font-mono text-[10px] text-[#78817B]">
                                  (code {release.version_code})
                                </span>
                              </p>
                              <p className="truncate text-[10px] text-[#5F6862]">
                                min {release.min_supported_version_code} ·{" "}
                                {release.size_bytes
                                  ? `${Math.round(release.size_bytes / 1024 / 1024)} MB · `
                                  : ""}
                                {release.is_active ? "active" : "inactive"}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <a
                                href={release.apk_url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[10px] font-medium text-[#4E6351] hover:underline"
                              >
                                APK
                              </a>
                              <button
                                type="button"
                                onClick={() => toggleAppRelease(release)}
                                disabled={appControlBusy === `release:${release.id}`}
                                className={`rounded-lg px-2.5 py-1 text-[10px] font-medium transition disabled:opacity-50 ${
                                  release.is_active
                                    ? "bg-[#5F7562]/15 text-[#4E6351]"
                                    : "bg-[#1F2421]/[0.05] text-[#5F6862]"
                                }`}
                              >
                                {release.is_active ? "Active" : "Inactive"}
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    <form onSubmit={publishAppRelease} className="mt-4 space-y-2 border-t border-[#1F2421]/[0.07] pt-4">
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                        Register / update release
                      </p>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <input
                          type="number"
                          min={1}
                          required
                          value={releaseForm.version_code}
                          onChange={(e) =>
                            setReleaseForm((current) => ({
                              ...current,
                              version_code: e.target.value,
                            }))
                          }
                          placeholder="Version code (e.g. 3)"
                          className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                        <input
                          required
                          value={releaseForm.version_name}
                          onChange={(e) =>
                            setReleaseForm((current) => ({
                              ...current,
                              version_name: e.target.value,
                            }))
                          }
                          placeholder="Version name (e.g. 1.2.0)"
                          className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                        <input
                          type="number"
                          min={1}
                          value={releaseForm.min_supported_version_code}
                          onChange={(e) =>
                            setReleaseForm((current) => ({
                              ...current,
                              min_supported_version_code: e.target.value,
                            }))
                          }
                          placeholder="Min supported code (defaults to version)"
                          className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                        <input
                          type="number"
                          min={0}
                          value={releaseForm.size_bytes}
                          onChange={(e) =>
                            setReleaseForm((current) => ({
                              ...current,
                              size_bytes: e.target.value,
                            }))
                          }
                          placeholder="APK size in bytes (optional)"
                          className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                      </div>
                      <input
                        required
                        value={releaseForm.apk_url}
                        onChange={(e) =>
                          setReleaseForm((current) => ({ ...current, apk_url: e.target.value }))
                        }
                        placeholder="https://github.com/.../releases/download/v1.2.0/guardian.apk"
                        className="w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                      />
                      <input
                        value={releaseForm.sha256}
                        onChange={(e) =>
                          setReleaseForm((current) => ({ ...current, sha256: e.target.value }))
                        }
                        placeholder="SHA-256 checksum (optional)"
                        className="w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                      />
                      <textarea
                        value={releaseForm.release_notes}
                        onChange={(e) =>
                          setReleaseForm((current) => ({
                            ...current,
                            release_notes: e.target.value,
                          }))
                        }
                        rows={2}
                        placeholder="Release notes shown in the app"
                        className="w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={appControlBusy === "release:publish"}
                        className="flex items-center gap-1.5 rounded-lg bg-[#5F7562] px-3 py-2 text-[11px] font-semibold text-[#FAFBF9] hover:brightness-105 disabled:opacity-50"
                      >
                        <Send className="h-3 w-3" />
                        {appControlBusy === "release:publish" ? "Publishing..." : "Publish release"}
                      </button>
                    </form>
                  </div>

                  <div className="panel p-5">
                    <h2 className="text-sm font-semibold">Remote config</h2>
                    <p className="text-xs text-[#5F6862]">
                      Applied by devices on their next sync or push wake. Command polling is
                      clamped to 5-60 minutes.
                    </p>
                    <form onSubmit={saveAppConfig} className="mt-3 space-y-3">
                      <label className="block text-[11px] text-[#5F6862]">
                        Command poll interval (minutes)
                        <input
                          type="number"
                          min={5}
                          max={60}
                          value={configForm.command_poll_minutes}
                          onChange={(e) =>
                            setConfigForm((current) => ({
                              ...current,
                              command_poll_minutes: e.target.value,
                            }))
                          }
                          className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block text-[11px] text-[#5F6862]">
                        Maintenance banner
                        <input
                          value={configForm.maintenance_banner}
                          onChange={(e) =>
                            setConfigForm((current) => ({
                              ...current,
                              maintenance_banner: e.target.value,
                            }))
                          }
                          placeholder="Shown at the top of the app (empty = hidden)"
                          className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="block text-[11px] text-[#5F6862]">
                        Force-update message
                        <textarea
                          rows={2}
                          value={configForm.force_update_message}
                          onChange={(e) =>
                            setConfigForm((current) => ({
                              ...current,
                              force_update_message: e.target.value,
                            }))
                          }
                          className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        />
                      </label>
                      <label className="flex items-center justify-between rounded-lg bg-white/65 px-3 py-2 text-xs">
                        <span>Admin messages enabled</span>
                        <input
                          type="checkbox"
                          checked={configForm.admin_messages_enabled}
                          onChange={(e) =>
                            setConfigForm((current) => ({
                              ...current,
                              admin_messages_enabled: e.target.checked,
                            }))
                          }
                        />
                      </label>
                      <label className="flex items-center justify-between rounded-lg bg-white/65 px-3 py-2 text-xs">
                        <span>Capture photo on trigger by default</span>
                        <input
                          type="checkbox"
                          checked={configForm.photo_capture_default}
                          onChange={(e) =>
                            setConfigForm((current) => ({
                              ...current,
                              photo_capture_default: e.target.checked,
                            }))
                          }
                        />
                      </label>
                      <button
                        type="submit"
                        disabled={appControlBusy === "config"}
                        className="rounded-lg bg-[#5F7562] px-3 py-2 text-[11px] font-semibold text-[#FAFBF9] hover:brightness-105 disabled:opacity-50"
                      >
                        {appControlBusy === "config" ? "Saving..." : "Save config"}
                      </button>
                    </form>
                  </div>
                </div>

                <div className="grid gap-5 xl:grid-cols-2">
                  <div className="panel p-5">
                    <h2 className="text-sm font-semibold">Send admin notification</h2>
                    <p className="text-xs text-[#5F6862]">
                      Stored in the in-app inbox for every recipient. Push is best-effort and
                      falls back to inbox polling when FCM is not configured.
                    </p>
                    <form onSubmit={sendAdminPush} className="mt-3 space-y-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          value={notifyForm.target_type}
                          onChange={(e) =>
                            setNotifyForm((current) => ({
                              ...current,
                              target_type: e.target.value as "all" | "user" | "device",
                              target_id: "",
                            }))
                          }
                          className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                        >
                          <option value="all">All active users</option>
                          <option value="user">One user</option>
                          <option value="device">One device</option>
                        </select>
                        {notifyForm.target_type === "user" ? (
                          <select
                            value={notifyForm.target_id}
                            onChange={(e) =>
                              setNotifyForm((current) => ({
                                ...current,
                                target_id: e.target.value,
                              }))
                            }
                            className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                          >
                            <option value="">Select user</option>
                            {users.map((user) => (
                              <option key={user.id} value={user.id}>
                                {user.email}
                              </option>
                            ))}
                          </select>
                        ) : notifyForm.target_type === "device" ? (
                          <select
                            value={notifyForm.target_id}
                            onChange={(e) =>
                              setNotifyForm((current) => ({
                                ...current,
                                target_id: e.target.value,
                              }))
                            }
                            className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                          >
                            <option value="">Select device</option>
                            {guardDevices.map((device) => (
                              <option key={device.id} value={device.id}>
                                {device.label || device.device_fingerprint.slice(0, 12)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="rounded-lg bg-white/50 px-3 py-2 text-[11px] text-[#78817B]">
                            Every active account receives an inbox message.
                          </div>
                        )}
                      </div>
                      <input
                        required
                        value={notifyForm.title}
                        onChange={(e) =>
                          setNotifyForm((current) => ({ ...current, title: e.target.value }))
                        }
                        placeholder="Title"
                        className="w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                      />
                      <textarea
                        required
                        rows={3}
                        value={notifyForm.body}
                        onChange={(e) =>
                          setNotifyForm((current) => ({ ...current, body: e.target.value }))
                        }
                        placeholder="Message body"
                        className="w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs"
                      />
                      <label className="flex items-center gap-2 text-[11px] text-[#5F6862]">
                        <input
                          type="checkbox"
                          checked={notifyForm.high_priority}
                          onChange={(e) =>
                            setNotifyForm((current) => ({
                              ...current,
                              high_priority: e.target.checked,
                            }))
                          }
                        />
                        High priority push
                      </label>
                      <button
                        type="submit"
                        disabled={appControlBusy === "notify"}
                        className="flex items-center gap-1.5 rounded-lg bg-[#5F7562] px-3 py-2 text-[11px] font-semibold text-[#FAFBF9] hover:brightness-105 disabled:opacity-50"
                      >
                        <Bell className="h-3 w-3" />
                        {appControlBusy === "notify" ? "Sending..." : "Send notification"}
                      </button>
                    </form>
                  </div>

                  <div className="panel p-5">
                    <h2 className="text-sm font-semibold">Recent admin messages</h2>
                    <p className="text-xs text-[#5F6862]">
                      Latest inbox items created from this dashboard.
                    </p>
                    {sentNotifications.length === 0 ? (
                      <p className="mt-3 text-xs text-[#5F6862]">No admin messages sent yet.</p>
                    ) : (
                      <ul className="mt-3 divide-y divide-[#1F2421]/[0.06]">
                        {sentNotifications.slice(0, 12).map((item) => (
                          <li key={item.id} className="flex items-start justify-between gap-3 py-2.5">
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium">{item.title}</p>
                              <p className="truncate text-[10px] text-[#5F6862]">
                                {item.user_email || item.user_id.slice(0, 8)}
                                {item.target_device_id ? " · device target" : ""}
                              </p>
                            </div>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                                item.is_read
                                  ? "bg-[#1F2421]/[0.05] text-[#5F6862]"
                                  : "bg-[#5F7562]/15 text-[#4E6351]"
                              }`}
                            >
                              {item.is_read ? "read" : "unread"}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {tab === "knowledge" && (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-3 lg:col-span-2">
              {knowledge.map((doc) => (
                <div
                  key={doc.id}
                  className="flex flex-wrap items-center justify-between gap-3 panel p-4"
                >
                  <div>
                    <p className="text-sm font-semibold">{doc.title}</p>
                    <p className="text-xs text-[#5F6862]">
                      {doc.publisher} • Verified {doc.last_verified} • {doc.jurisdiction}
                    </p>
                  </div>
                  {isAdmin && (
                    <div className="flex gap-2">
                      <button
                        onClick={() => reindexDoc(doc.id)}
                        className="rounded-lg border border-[#1F2421]/[0.08] bg-white/70 px-3 py-1.5 text-xs hover:border-[#5F7562]"
                      >
                        Re-index
                      </button>
                      <button
                        onClick={() => toggleDoc(doc.id)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                          doc.is_active
                            ? "bg-[#5F7562]/15 text-[#4E6351]"
                            : "bg-[#B94444]/12 text-[#9E3B3B]"
                        }`}
                      >
                        {doc.is_active ? "Active" : "Disabled"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
            {isAdmin ? (
              <form
                onSubmit={addKnowledgeDoc}
                className="space-y-3 panel p-5"
              >
                <h2 className="text-sm font-semibold">Add Verified Source</h2>
                <input
                  value={newDocId}
                  onChange={(e) => setNewDocId(e.target.value)}
                  placeholder="Doc ID (e.g. btrc_notice_08)"
                  required
                  className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 px-3 py-2 text-xs"
                />
                <input
                  value={newDocTitle}
                  onChange={(e) => setNewDocTitle(e.target.value)}
                  placeholder="Document Title"
                  required
                  className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 px-3 py-2 text-xs"
                />
                <input
                  value={newDocPublisher}
                  onChange={(e) => setNewDocPublisher(e.target.value)}
                  placeholder="Official Publisher"
                  required
                  className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 px-3 py-2 text-xs"
                />
                <input
                  value={newDocUrl}
                  onChange={(e) => setNewDocUrl(e.target.value)}
                  placeholder="https://..."
                  required
                  className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 px-3 py-2 text-xs"
                />
                <textarea
                  value={newDocContent}
                  onChange={(e) => setNewDocContent(e.target.value)}
                  placeholder="Verified guidance text..."
                  rows={4}
                  required
                  className="w-full rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-3 text-xs"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#5F7562] py-2.5 text-xs font-semibold text-[#FAFBF9]"
                >
                  Ingest & Index Document
                </button>
              </form>
            ) : (
              <div className="panel h-fit p-5 text-xs leading-relaxed text-[#5F6862]">
                Reviewers have read-only access to the verified knowledge base.
                Only admins can add, re-index, or disable sources.
              </div>
            )}
          </div>
        )}

        {tab === "monitoring" && monitoring && (
          <div className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { label: "AI requests", value: monitoring.ai_stats.total_requests, tone: "text-[#4E6351]" },
                {
                  label: "Fallback rate",
                  value: `${Math.round(
                    (monitoring.ai_stats.fallback_requests /
                      Math.max(1, monitoring.ai_stats.total_requests)) *
                      100
                  )}%`,
                  tone: "text-[#8C6226]",
                },
                { label: "Avg latency", value: `${monitoring.ai_stats.avg_latency_ms} ms`, tone: "text-[#6A7058]" },
                { label: "Tokens used", value: monitoring.ai_stats.total_tokens, tone: "text-[#6A7058]" },
              ].map((kpi) => (
                <div key={kpi.label} className="stat-card p-5">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#78817B]">
                    {kpi.label}
                  </p>
                  <p className={`mt-2 text-3xl font-semibold ${kpi.tone}`}>{kpi.value}</p>
                </div>
              ))}
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <div className="panel p-5">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">LLM providers</h2>
                  <span className="badge">
                    {monitoring.llm_config.groq_configured || monitoring.llm_config.gemini_configured
                      ? "live keys"
                      : "fallback mode"}
                  </span>
                </div>
                <div className="space-y-3 text-xs">
                  {[
                    {
                      name: monitoring.llm_config.primary_provider,
                      model: monitoring.llm_config.groq_model,
                      ready: monitoring.llm_config.groq_configured,
                      role: "Primary",
                    },
                    {
                      name: monitoring.llm_config.fallback_provider,
                      model: monitoring.llm_config.gemini_model,
                      ready: monitoring.llm_config.gemini_configured,
                      role: "Fallback",
                    },
                  ].map((provider) => (
                    <div
                      key={provider.name}
                      className="flex items-center justify-between gap-3 rounded-xl border border-[#1F2421]/[0.08] bg-white/45 p-3"
                    >
                      <div>
                        <p className="font-medium text-[#1F2421]">
                          {provider.name}{" "}
                          <span className="text-[10px] text-[#78817B]">({provider.role})</span>
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] text-[#78817B]">{provider.model}</p>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] ${
                          provider.ready
                            ? "bg-[#5F7562]/15 text-[#4E6351]"
                            : "bg-[#B58A42]/10 text-[#8C6226]"
                        }`}
                      >
                        {provider.ready ? "configured" : "no key"}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-xl bg-white/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#78817B]">Requests</p>
                    <p className="mt-1 text-lg font-semibold text-[#1F2421]">
                      {monitoring.ai_stats.total_requests}
                    </p>
                  </div>
                  <div className="rounded-xl bg-white/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#78817B]">Fallbacks</p>
                    <p className="mt-1 text-lg font-semibold text-[#8C6226]">
                      {monitoring.ai_stats.fallback_requests}
                    </p>
                  </div>
                </div>
              </div>

              <div className="panel p-5">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">ML inference</h2>
                  <span className="badge">{monitoring.ml_stats.models_loaded ? "loaded" : "offline"}</span>
                </div>
                <p className="font-mono text-[11px] text-[#4E6351]">
                  {monitoring.ml_stats.model_version}
                </p>
                <div className="mt-4 space-y-2 text-xs">
                  {[
                    ["Activity classifier", monitoring.ml_stats.best_activity_classifier],
                    ["Anomaly detector", monitoring.ml_stats.best_anomaly_detector],
                    ["Logged inferences", monitoring.ml_stats.total_inferences],
                  ].map(([label, value]) => (
                    <div
                      key={String(label)}
                      className="flex items-center justify-between rounded-xl bg-white/50 px-3 py-2"
                    >
                      <span className="text-[#5F6862]">{label}</span>
                      <span className="font-medium text-[#1F2421]">{value}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <div className="panel p-5">
                <h2 className="mb-3 text-sm font-semibold">Feature breakdown</h2>
                {Object.keys(monitoring.feature_breakdown || {}).length === 0 ? (
                  <p className="text-xs text-[#78817B]">No AI calls recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {Object.entries(monitoring.feature_breakdown || {})
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 8)
                      .map(([feature, count]) => {
                        const max = Math.max(
                          ...Object.values(monitoring.feature_breakdown || {})
                        );
                        return (
                          <div key={feature}>
                            <div className="mb-1 flex justify-between text-[11px]">
                              <span className="text-[#2C322E]">{feature.replaceAll("_", " ")}</span>
                              <span className="text-[#5F6862]">{count}</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-[#1F2421]/[0.05]">
                              <div
                                className="bar-grow h-full rounded-full bg-[#5F7562]"
                                style={{ width: `${Math.round((count / Math.max(1, max)) * 100)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>

              <div className="panel p-5">
                <h2 className="mb-3 text-sm font-semibold">Provider breakdown</h2>
                {Object.keys(monitoring.provider_breakdown || {}).length === 0 ? (
                  <p className="text-xs text-[#78817B]">No provider calls recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {Object.entries(monitoring.provider_breakdown || {}).map(([provider, count]) => (
                      <div
                        key={provider}
                        className="flex items-center justify-between rounded-xl border border-[#1F2421]/[0.08] bg-white/45 px-3 py-2 text-xs"
                      >
                        <span className="text-[#2C322E]">{provider}</span>
                        <span className="rounded-full bg-[#7A8569]/10 px-2 py-0.5 text-[#6A7058]">
                          {count}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="panel overflow-hidden">
              <div className="flex items-center justify-between border-b border-[#1F2421]/[0.08] px-5 py-4">
                <h2 className="text-sm font-semibold">Recent AI interactions</h2>
                <span className="text-[10px] text-[#78817B]">latest 20</span>
              </div>
              {(monitoring.recent_interactions || []).length === 0 ? (
                <p className="px-5 py-6 text-xs text-[#78817B]">
                  No AI interactions yet. Use the Copilot or run an incident assessment to generate telemetry.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-white/45 text-[10px] uppercase tracking-[0.12em] text-[#78817B]">
                      <tr>
                        <th className="px-4 py-2.5">Feature</th>
                        <th className="px-4 py-2.5">Provider</th>
                        <th className="px-4 py-2.5">Model</th>
                        <th className="px-4 py-2.5">Latency</th>
                        <th className="px-4 py-2.5">Tokens</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5">When</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {(monitoring.recent_interactions || []).map((interaction) => (
                        <tr key={interaction.id} className="text-[#2C322E]">
                          <td className="px-4 py-2.5 font-medium text-[#1F2421]">
                            {interaction.feature.replaceAll("_", " ")}
                          </td>
                          <td className="px-4 py-2.5">{interaction.provider}</td>
                          <td className="px-4 py-2.5 font-mono text-[10px] text-[#78817B]">
                            {interaction.model_name}
                          </td>
                          <td className="px-4 py-2.5">{interaction.latency_ms} ms</td>
                          <td className="px-4 py-2.5">
                            {interaction.prompt_tokens + interaction.completion_tokens}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] ${
                                interaction.status === "success"
                                  ? "bg-[#5F7562]/15 text-[#4E6351]"
                                  : interaction.used_fallback
                                    ? "bg-[#B58A42]/10 text-[#8C6226]"
                                    : "bg-[#B55858]/10 text-[#8C2F2F]"
                              }`}
                            >
                              {interaction.used_fallback ? "fallback" : interaction.status}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-[10px] text-[#78817B]">
                            {new Date(interaction.created_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "guard" && (
          <div className="space-y-6">
            {guardDeviceNotice && (
              <div className="rounded-xl border border-[#5F7562]/30 bg-[#5F7562]/10 p-4 text-sm text-[#4E6351]">
                {guardDeviceNotice}
              </div>
            )}
            <div className="panel p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold">Fleet</h2>
                  <p className="mt-0.5 text-xs text-[#5F6862]">
                    {guardFleet.online + guardFleet.lockdown} of {guardFleet.total} reachable
                    {guardFleet.lockdown > 0 && (
                      <>
                        {" · "}
                        <span className="font-medium text-[#9E3B3B]">
                          {guardFleet.lockdown} in lockdown
                        </span>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: "all" as const, label: "All", count: guardFleet.total },
                    { id: "lockdown" as const, label: "Lockdown", count: guardFleet.lockdown },
                    { id: "online" as const, label: "Online", count: guardFleet.online },
                    { id: "offline" as const, label: "Offline", count: guardFleet.offline },
                  ].map((view) => (
                    <button
                      key={view.id}
                      type="button"
                      onClick={() => setGuardView(view.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                        guardView === view.id
                          ? "bg-[#1F2421] text-[#FCFCFA]"
                          : "border border-[#1F2421]/[0.10] bg-white text-[#5F6862] hover:text-[#1F2421]"
                      }`}
                    >
                      {view.label}{" "}
                      <span className="font-mono tabular-nums">{view.count}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-4 flex h-1.5 w-full gap-[3px] overflow-hidden rounded-full">
                {guardFleet.lockdown > 0 && (
                  <span
                    className="h-full rounded-full bg-[#B94444]"
                    style={{
                      width: `${(guardFleet.lockdown / Math.max(guardFleet.total, 1)) * 100}%`,
                    }}
                  />
                )}
                {guardFleet.online > 0 && (
                  <span
                    className="h-full rounded-full bg-[#5F7562]"
                    style={{
                      width: `${(guardFleet.online / Math.max(guardFleet.total, 1)) * 100}%`,
                    }}
                  />
                )}
                {guardFleet.offline > 0 && (
                  <span
                    className="h-full rounded-full bg-[#1F2421]/15"
                    style={{
                      width: `${(guardFleet.offline / Math.max(guardFleet.total, 1)) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            {guardDevices.length === 0 ? (
              <div className="panel p-8 text-center">
                <p className="text-sm text-[#5F6862]">
                  No Guard heartbeats yet. Devices appear after an authorized app session syncs.
                </p>
              </div>
            ) : guardVisibleDevices.length === 0 ? (
              <div className="panel p-8 text-center">
                <p className="text-sm text-[#5F6862]">No devices in this view.</p>
                <button
                  type="button"
                  onClick={() => setGuardView("all")}
                  className="mt-2 text-xs font-medium text-[#4E6351] underline-offset-2 hover:underline"
                >
                  Show all devices
                </button>
              </div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
                {guardVisibleDevices.map((device) => {
                  const controls = [
                    {
                      label: "Lock",
                      ready: device.secure_lock,
                      icon: <Lock className="h-3.5 w-3.5" />,
                    },
                    {
                      label: "Admin",
                      ready: device.device_admin,
                      icon: <Shield className="h-3.5 w-3.5" />,
                    },
                    {
                      label: "Power",
                      ready: device.accessibility_enabled,
                      icon: <Power className="h-3.5 w-3.5" />,
                    },
                    {
                      label: "Overlay",
                      ready: device.overlay_enabled,
                      icon: <Layers className="h-3.5 w-3.5" />,
                    },
                  ];
                  const readyCount = controls.filter((control) => control.ready).length;
                  const defenceFill =
                    readyCount === 4
                      ? "#5F7562"
                      : readyCount === 0
                        ? "#B94444"
                        : "rgba(31,36,33,0.28)";
                  const battery = device.battery_percent ?? null;
                  const batteryFill = battery != null && battery <= 15 ? "#B94444" : "#5F7562";
                  const seenLabel =
                    device.seconds_since_seen != null
                      ? `${Math.max(0, Math.floor(device.seconds_since_seen / 60))}m ago`
                      : "never seen";
                  return (
                    <article
                      key={device.id}
                      className={`rounded-2xl border p-4 ${
                        device.lockdown_active
                          ? "border-[#B94444]/30 bg-[#B94444]/[0.04]"
                          : "border-[#1F2421]/[0.10] bg-[#FCFCFA]"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <div
                          className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${
                            device.lockdown_active
                              ? "border-[#B94444]/25 bg-[#B94444]/[0.06] text-[#B94444]"
                              : "border-[#1F2421]/[0.08] bg-white text-[#2C322E]"
                          }`}
                          title={device.device_fingerprint}
                        >
                          <Smartphone className="h-5 w-5" strokeWidth={1.75} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#1F2421]">
                            {device.label ||
                              `${device.brand || ""} ${device.model || ""}`.trim() ||
                              "Android device"}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-[#5F6862]">
                            {device.user_name || device.user_email || device.user_id}
                          </p>
                        </div>
                        {device.lockdown_active ? (
                          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[#B94444]/12 px-2.5 py-1 text-[10px] font-semibold text-[#9E3B3B]">
                            <Siren className="h-3 w-3" /> Lockdown
                          </span>
                        ) : !device.online ? (
                          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[#1F2421]/[0.05] px-2.5 py-1 text-[10px] font-medium text-[#5F6862]">
                            <WifiOff className="h-3 w-3" /> Offline
                          </span>
                        ) : device.armed ? (
                          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[#5F7562]/12 px-2.5 py-1 text-[10px] font-medium text-[#4E6351]">
                            <Shield className="h-3 w-3" /> Armed
                          </span>
                        ) : (
                          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[#1F2421]/[0.05] px-2.5 py-1 text-[10px] font-medium text-[#5F6862]">
                            <Wifi className="h-3 w-3" /> Online
                          </span>
                        )}
                      </div>

                      <div className="mt-4 grid grid-cols-2 gap-4">
                        <div>
                          <div className="flex items-baseline justify-between">
                            <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                              Defence
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[#2C322E]">
                              {readyCount}/4
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[#1F2421]/[0.07]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${(readyCount / 4) * 100}%`,
                                background: defenceFill,
                              }}
                            />
                          </div>
                        </div>
                        <div>
                          <div className="flex items-baseline justify-between">
                            <span className="flex items-center gap-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                              <BatteryMedium className="h-3 w-3" strokeWidth={1.75} />
                              Battery
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[#2C322E]">
                              {battery != null ? `${battery}%` : "—"}
                            </span>
                          </div>
                          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[#1F2421]/[0.07]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${battery ?? 0}%`,
                                background: batteryFill,
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-[#78817B]">
                          Controls
                        </span>
                        {controls.map((control) => (
                          <span
                            key={control.label}
                            title={`${control.label}: ${control.ready ? "ready" : "missing"}`}
                            className={`flex items-center gap-1 text-[10px] ${
                              control.ready ? "text-[#4E6351]" : "text-[#A9AFA9]"
                            }`}
                          >
                            {control.icon}
                            {control.label}
                          </span>
                        ))}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#1F2421]/[0.07] pt-3">
                        <p className="font-mono text-[10px] tabular-nums text-[#78817B]">
                          {seenLabel} · v{device.app_version || "?"} · Android{" "}
                          {device.android_version || "?"} · SIM {device.sim_state || "?"}
                          {device.pending_commands > 0 && (
                            <span className="text-[#4E6351]">
                              {" "}
                              · {device.pending_commands} queued
                            </span>
                          )}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openCommandComposer(device.id, "request_checkin")}
                            className="flex items-center gap-1 rounded-lg bg-[#5F7562] px-2.5 py-1.5 text-[11px] font-medium text-[#FAFBF9] transition hover:brightness-105"
                          >
                            <Send className="h-3 w-3" /> Check-in
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => openCommandComposer(device.id, "sync_now")}
                              title="Request an immediate telemetry sync"
                              className="grid h-7 w-7 place-items-center rounded-lg border border-[#1F2421]/[0.10] bg-white text-[#2C322E] transition hover:border-[#5F7562]/40"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() =>
                                openCommandComposer(device.id, "request_location_ping")
                              }
                              className="flex items-center gap-1 rounded-lg border border-[#1F2421]/[0.10] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#2C322E] transition hover:border-[#5F7562]/40"
                            >
                              <MapPin className="h-3 w-3" /> Location
                            </button>
                          )}
                          {isAdmin && !device.lockdown_active && (
                            <button
                              type="button"
                              onClick={() => openCommandComposer(device.id, "engage_lockdown")}
                              title="Remote lockdown (admin override)"
                              className="flex items-center gap-1 rounded-lg border border-[#B94444]/30 bg-[#B94444]/[0.06] px-2.5 py-1.5 text-[11px] font-medium text-[#9E3B3B] transition hover:bg-[#B94444]/10"
                            >
                              <Lock className="h-3 w-3" /> Lockdown
                            </button>
                          )}
                          {isAdmin && device.lockdown_active && (
                            <button
                              type="button"
                              onClick={() => openCommandComposer(device.id, "end_lockdown")}
                              title="Release remote lockdown (admin override)"
                              className="flex items-center gap-1 rounded-lg bg-[#5F7562] px-2.5 py-1.5 text-[11px] font-medium text-[#FAFBF9] transition hover:brightness-105"
                            >
                              <Shield className="h-3 w-3" /> Unlock
                            </button>
                          )}
                          {isAdmin && device.lockdown_active && (
                            <button
                              type="button"
                              onClick={() => openCommandComposer(device.id, "stop_siren")}
                              title="Stop the siren without the on-device PIN"
                              className="grid h-7 w-7 place-items-center rounded-lg border border-[#B58234]/30 bg-[#B58234]/10 text-[#8C6226] transition hover:bg-[#B58234]/15"
                            >
                              <Siren className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => deleteGuardDevice(device)}
                              disabled={guardDeviceActionBusy === device.id}
                              title="Remove device"
                              className="grid h-7 w-7 place-items-center rounded-lg text-[#9E3B3B] transition hover:bg-[#B94444]/10 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            <div className="panel p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">Commands</h2>
                  <p className="text-xs text-[#5F6862]">
                    Every command needs a reason and is audited. Check-ins are open to
                    reviewers. Admin-only actions wake the device with push (or wait for the
                    next {appConfig?.command_poll_minutes ?? 15}-minute sync).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCommandComposerOpen((open) => !open)}
                  className="flex items-center gap-1.5 rounded-lg border border-[#1F2421]/[0.10] bg-white px-3 py-1.5 text-[11px] font-medium text-[#2C322E] transition hover:border-[#5F7562]/40"
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 transition-transform ${
                      commandComposerOpen ? "rotate-90" : ""
                    }`}
                  />
                  {commandComposerOpen ? "Close composer" : "New command"}
                </button>
              </div>

              {commandComposerOpen && (
                <form
                  id="guard-command-composer"
                  onSubmit={reviewGuardCommand}
                  className="mt-4 grid gap-3 rounded-xl border border-[#1F2421]/[0.07] bg-white/70 p-4 lg:grid-cols-3"
                >
                  <label className="block text-[11px] text-[#5F6862]">
                    Device
                    <select
                      value={commandDeviceId}
                      onChange={(e) => setCommandDeviceId(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs text-[#1F2421]"
                    >
                      <option value="">Select device</option>
                      {guardDevices.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.label || device.user_email || device.id.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-[11px] text-[#5F6862]">
                    Command
                    <select
                      value={commandType}
                      onChange={(e) => setCommandType(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs text-[#1F2421]"
                    >
                      <option value="request_checkin">Check-in request</option>
                      {isAdmin && (
                        <>
                          <option value="request_location_ping">Location ping (admin only)</option>
                          <option value="sync_now">Sync now (admin only)</option>
                          <option value="engage_lockdown">Remote lockdown (admin only)</option>
                          <option value="end_lockdown">Release lockdown (admin only)</option>
                          <option value="stop_siren">Stop siren without PIN (admin only)</option>
                        </>
                      )}
                    </select>
                  </label>
                  <label className="block text-[11px] text-[#5F6862]">
                    Expires in (minutes)
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={commandExpiry}
                      onChange={(e) => setCommandExpiry(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs text-[#1F2421]"
                    />
                  </label>
                  <label className="block text-[11px] text-[#5F6862] lg:col-span-3">
                    Reason (stored in command history and audit log)
                    <textarea
                      value={commandReason}
                      onChange={(e) => setCommandReason(e.target.value)}
                      rows={2}
                      minLength={3}
                      maxLength={500}
                      required
                      placeholder="Why is this command needed?"
                      className="mt-1 w-full rounded-lg border border-[#1F2421]/[0.08] bg-white px-3 py-2 text-xs text-[#1F2421]"
                    />
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-3 lg:col-span-3">
                    <p className="text-[10px] text-[#78817B]">
                      Delivered immediately when push is configured; otherwise picked up on the
                      next telemetry sync (up to {appConfig?.command_poll_minutes ?? 15} minutes).
                    </p>
                    <button
                      type="submit"
                      className="flex items-center gap-1.5 rounded-lg bg-[#5F7562] px-3 py-1.5 text-[11px] font-semibold text-[#FAFBF9] hover:brightness-105"
                    >
                      <Send className="h-3.5 w-3.5" /> Review command
                    </button>
                  </div>
                </form>
              )}

              {commandError && (
                <p className="mt-3 rounded-lg bg-[#B94444]/10 p-3 text-xs text-[#9E3B3B]">
                  {commandError}
                </p>
              )}
              {commandNotice && (
                <p className="mt-3 rounded-lg bg-[#5F7562]/10 p-3 text-xs text-[#4E6351]">
                  {commandNotice}
                </p>
              )}

              <div className="mt-5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#1F2421]">History</h3>
                  <select
                    value={commandStatusFilter}
                    onChange={(e) => setCommandStatusFilter(e.target.value)}
                    className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-2.5 py-1.5 text-[11px]"
                  >
                    <option value="all">All statuses</option>
                    <option value="pending">Pending</option>
                    <option value="delivered">Delivered</option>
                    <option value="acknowledged">Acknowledged</option>
                    <option value="failed">Failed</option>
                    <option value="cancelled">Cancelled</option>
                    <option value="expired">Expired</option>
                  </select>
                </div>
                {filteredCommands.length === 0 ? (
                  <p className="text-xs text-[#5F6862]">No commands queued yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#1F2421]/[0.08] text-[10px] uppercase tracking-[0.08em] text-[#78817B]">
                        <tr>
                          <th className="py-2 font-medium">Requested</th>
                          <th className="py-2 font-medium">Device</th>
                          <th className="py-2 font-medium">Command</th>
                          <th className="py-2 font-medium">Reason</th>
                          <th className="py-2 font-medium">Status</th>
                          <th className="py-2 font-medium">Delivery</th>
                          <th className="py-2 font-medium">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1F2421]/[0.06]">
                        {filteredCommands.map((command) => {
                          const tone = commandStatusTone(command.status);
                          return (
                            <tr key={command.id}>
                              <td className="py-2.5 font-mono text-[10px] tabular-nums text-[#5F6862]">
                                {new Date(command.requested_at).toLocaleString()}
                              </td>
                              <td className="py-2.5">{deviceLabel(command.device_id)}</td>
                              <td className="py-2.5 font-mono text-[10px] text-[#4E6351]">
                                {command.command}
                              </td>
                              <td className="max-w-[220px] py-2.5 text-[11px] text-[#2C322E]">
                                {command.reason || "—"}
                              </td>
                              <td className="py-2.5">
                                <span className="flex items-center gap-1.5">
                                  <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} />
                                  <span className={`text-[11px] ${tone.text}`}>
                                    {command.status}
                                  </span>
                                </span>
                              </td>
                              <td className="py-2.5 font-mono text-[10px] tabular-nums text-[#5F6862]">
                                {command.acknowledged_at
                                  ? `ack ${new Date(command.acknowledged_at).toLocaleTimeString()}`
                                  : command.delivered_at
                                    ? `delivered ${new Date(command.delivered_at).toLocaleTimeString()}`
                                    : command.expires_at
                                      ? `expires ${new Date(command.expires_at).toLocaleTimeString()}`
                                      : "—"}
                              </td>
                              <td className="py-2.5">
                                {(command.status === "pending" ||
                                  command.status === "delivered") && (
                                  <button
                                    onClick={() => cancelGuardCommand(command.id)}
                                    className="text-[10px] font-medium text-[#9E3B3B] hover:underline"
                                  >
                                    Cancel
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            <div className="panel p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">Event log</h2>
                  <p className="text-xs text-[#5F6862]">
                    Trigger, reply, SIM, lock and degraded-lockdown telemetry from device outboxes.
                  </p>
                </div>
                <select
                  value={guardDeviceFilter}
                  onChange={(e) => setGuardDeviceFilter(e.target.value)}
                  className="rounded-lg border border-[#1F2421]/[0.08] bg-white px-2.5 py-1.5 text-[11px]"
                >
                  <option value="all">All devices</option>
                  {guardDevices.map((device) => (
                    <option key={device.id} value={device.id}>
                      {device.label}
                    </option>
                  ))}
                </select>
              </div>
              {filteredGuardEvents.length === 0 ? (
                <p className="text-xs text-[#5F6862]">No Guard events synced yet.</p>
              ) : (
                <ul className="divide-y divide-[#1F2421]/[0.06]">
                  {filteredGuardEvents.map((event) => (
                    <li
                      key={event.id}
                      className="flex flex-wrap items-start justify-between gap-3 py-3"
                    >
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span
                          className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                            event.severity === "critical"
                              ? "bg-[#B94444]"
                              : event.severity === "warning"
                                ? "border border-[#B94444] bg-transparent"
                                : "bg-[#5F7562]"
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="text-[11px]">
                            <span className="font-mono text-[#4E6351]">{event.event_type}</span>
                            <span className="ml-2 text-[9px] uppercase tracking-[0.1em] text-[#78817B]">
                              {event.severity}
                            </span>
                            <span className="ml-2 text-[10px] text-[#A9AFA9]">
                              {event.source || "guard"}
                            </span>
                          </p>
                          <p className="mt-0.5 text-xs text-[#2C322E]">{event.note}</p>
                          {(event.latitude != null || event.incident_id) && (
                            <p className="mt-1 font-mono text-[10px] text-[#78817B]">
                              {event.incident_id
                                ? `incident ${event.incident_id.slice(0, 8)} `
                                : ""}
                              {event.latitude != null && event.longitude != null
                                ? `${event.latitude.toFixed(4)}, ${event.longitude.toFixed(4)}`
                                : ""}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="font-mono text-[10px] tabular-nums text-[#78817B]">
                        {new Date(event.occurred_at).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {tab === "live" && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 panel p-4">
              <div>
                <h2 className="text-sm font-semibold">Guard Live Map</h2>
                <p className="text-xs text-[#5F6862]">
                  Latest location only • OpenStreetMap tiles • refreshes every 12s while visible
                </p>
              </div>
              <button
                onClick={refreshLiveMap}
                className="flex items-center gap-2 rounded-xl border border-[#1F2421]/[0.08] bg-white/65 px-3 py-1.5 text-xs hover:border-[#5F7562]/50"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh map
              </button>
            </div>

            <LiveGuardMap
              devices={liveMap?.devices ?? []}
              emergencies={emergencies}
              onOpenCaseFile={openCaseFile}
            />

            <div className="panel p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">Active Emergencies</h2>
                  <p className="text-xs text-[#5F6862]">
                    Guard incidents triggered in the last 30 minutes with a linked device event.
                  </p>
                </div>
                <span className="rounded-full bg-[#B94444]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#9E3B3B]">
                  {emergencies.length} active
                </span>
              </div>
              {emergencies.length === 0 ? (
                <p className="text-xs text-[#5F6862]">No active Guard emergencies.</p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {emergencies.map((emergency) => (
                    <div
                      key={emergency.incident_id}
                      className="rounded-xl border border-red-500/30 bg-[#B94444]/[0.06] p-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[#1F2421]">
                            {emergency.title}
                          </p>
                          <p className="text-[11px] text-[#5F6862]">
                            {emergency.device_label || deviceLabel(emergency.device_id)} •{" "}
                            {emergency.category.replace(/_/g, " ")} •{" "}
                            {new Date(emergency.occurred_at).toLocaleTimeString()}
                          </p>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${caseFileStatusClass(
                            emergency.case_file_status
                          )}`}
                        >
                          {emergency.case_file_status.replace(/_/g, " ")}
                        </span>
                      </div>
                      <p className="mt-2 text-xs text-[#2C322E]">{emergency.note}</p>
                      <button
                        onClick={() => openCaseFile(emergency.incident_id)}
                        className="mt-3 flex items-center gap-1.5 rounded-lg border border-[#5F7562]/40 bg-[#5F7562]/10 px-2.5 py-1 text-[11px] font-medium text-[#4E6351] hover:bg-[#5F7562]/20"
                      >
                        <FileText className="h-3 w-3" /> Open case file
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "logs" && <DeviceLogs token={token} isAdmin={isAdmin} />}

        {tab === "casefiles" && (
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-3 lg:col-span-1">
              <div className="flex flex-wrap items-center justify-between gap-2 panel p-3">
                <h2 className="text-sm font-semibold">Case files</h2>
                <select
                  value={caseFileStatusFilter}
                  onChange={(e) => setCaseFileStatusFilter(e.target.value)}
                  className="rounded-lg border border-[#1F2421]/[0.08] bg-white/65 px-2 py-1 text-[11px]"
                >
                  <option value="all">All incidents</option>
                  <option value="active">Active</option>
                  <option value="under_review">Under review</option>
                  <option value="additional_info_requested">Info requested</option>
                  <option value="approved">Approved</option>
                  <option value="closed">Closed</option>
                </select>
              </div>
              {filteredCaseFiles.length === 0 ? (
                <div className="panel p-6 text-center text-xs text-[#5F6862]">
                  No case files yet. A draft is generated on the device at trigger time and
                  synced on reconnection.
                </div>
              ) : (
                filteredCaseFiles.map((file) => (
                  <button
                    key={file.id}
                    onClick={() => openCaseFile(file.incident_id)}
                    className={`w-full rounded-2xl border p-4 text-left transition ${
                      selectedCaseFile?.incident_id === file.incident_id
                        ? "border-[#5F7562] bg-[#5F7562]/10"
                        : "border-[#1F2421]/[0.08] bg-white/75 hover:border-[#1F2421]/[0.12]"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="text-sm font-semibold text-[#1F2421]">
                        {file.incident_title}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${caseFileStatusClass(
                          file.case_file_status
                        )}`}
                      >
                        {file.case_file_status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-[#5F6862]">
                      {file.category.replace(/_/g, " ")} • {file.incident_status.replace(/_/g, " ")} • v
                      {file.version} • {file.source}
                    </p>
                    <p className="mt-1 text-[11px] text-[#2C322E]">
                      Device: {file.device_name || "Not provided"} • IMEI:{" "}
                      {file.imei_masked || "Not provided"}
                    </p>
                    <p className="mt-1 text-[11px] text-[#2C322E]">
                      {file.owner_name || file.owner_email || "Unknown owner"} •{" "}
                      {new Date(file.created_at).toLocaleString()}
                    </p>
                    {file.missing_information.length > 0 && (
                      <p className="mt-1 text-[10px] text-[#8C6226]">
                        Missing: {file.missing_information.slice(0, 3).join(", ")}
                        {file.missing_information.length > 3 ? "…" : ""}
                      </p>
                    )}
                  </button>
                ))
              )}
            </div>

            <div className="panel p-5 lg:col-span-2">
              {caseFileLoading ? (
                <div className="flex items-center gap-2 text-xs text-[#5F6862]">
                  <RefreshCw className="h-4 w-4 animate-spin text-[#4E6351]" /> Loading case file...
                </div>
              ) : caseFileError ? (
                <p className="rounded-lg bg-[#B94444]/10 p-3 text-xs text-[#9E3B3B]">{caseFileError}</p>
              ) : !selectedCaseFile ? (
                <p className="text-xs text-[#5F6862]">
                  Select a case file from the list, live map, or incident review panel.
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold">{selectedCaseFile.title}</h2>
                      <p className="text-xs text-[#5F6862]">
                        {selectedCaseFile.category.replace(/_/g, " ")} • incident{" "}
                        {selectedCaseFile.incident_id.slice(0, 8)} •{" "}
                        {selectedCaseFile.owner.name || selectedCaseFile.owner.email}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-[#1F2421]/[0.05] px-2.5 py-0.5 text-[10px] text-[#2C322E]">
                        {selectedCaseFile.status.replace(/_/g, " ")}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${caseFileStatusClass(
                          selectedCaseFile.case_file_status
                        )}`}
                      >
                        {selectedCaseFile.case_file_status.replace(/_/g, " ")}
                      </span>
                      <button
                        onClick={() => downloadCaseFilePdf(selectedCaseFile)}
                        disabled={!selectedCaseFile.draft_text}
                        className="flex items-center gap-1.5 rounded-lg border border-[#5F7562]/40 bg-[#5F7562]/10 px-3 py-1.5 text-[11px] font-medium text-[#4E6351] hover:bg-[#5F7562]/20 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Download className="h-3.5 w-3.5" /> Download PDF
                      </button>
                      <button
                        onClick={copyCaseFileText}
                        disabled={!selectedCaseFile.draft_text}
                        className="flex items-center gap-1.5 rounded-lg border border-[#1F2421]/[0.09] bg-white/60 px-3 py-1.5 text-[11px] font-medium text-[#2C322E] hover:bg-[#1F2421]/[0.07] disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy GD
                      </button>
                      <a
                        href="https://gd.police.gov.bd/"
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1.5 rounded-lg border border-[#60A5FA]/40 bg-[#60A5FA]/10 px-3 py-1.5 text-[11px] font-medium text-[#5E6D61] hover:bg-[#60A5FA]/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Online GD
                      </a>
                      <button
                        onClick={() => openCaseFile(selectedCaseFile.incident_id)}
                        disabled={caseFileLoading}
                        className="flex items-center gap-1.5 rounded-lg border border-[#1F2421]/[0.09] bg-white/60 px-3 py-1.5 text-[11px] font-medium text-[#2C322E] hover:bg-[#1F2421]/[0.07] disabled:opacity-40"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${caseFileLoading ? "animate-spin" : ""}`}
                        />{" "}
                        Refresh
                      </button>
                      {isAdmin && (
                        <button
                          onClick={() => regenerateCaseFile(selectedCaseFile.incident_id)}
                          className="flex items-center gap-1.5 rounded-lg border border-[#60A5FA]/40 bg-[#60A5FA]/10 px-3 py-1.5 text-[11px] font-medium text-[#5E6D61] hover:bg-[#60A5FA]/20"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Regenerate AI
                        </button>
                      )}
                    </div>
                  </div>

                  {caseFileNotice && (
                    <p className="rounded-lg bg-[#5F7562]/10 p-3 text-xs text-[#4E6351]">
                      {caseFileNotice}
                    </p>
                  )}

                  <p className="rounded-xl border border-amber-500/30 bg-[#B58234]/10 p-3 text-[11px] font-semibold text-[#8C6226]">
                    {selectedCaseFile.disclaimer}
                  </p>

                  {selectedCaseFile.case_file_status === "pending" && (
                    <p className="rounded-xl border border-[#1F2421]/[0.08] bg-white/65 p-3 text-xs text-[#5F6862]">
                      Case file pending: the draft is generated on the device at trigger time and
                      synced when connectivity returns.
                    </p>
                  )}

                  <div className="grid gap-2 text-xs sm:grid-cols-2">
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">Occurred</span>
                      <p className="mt-0.5 text-[#1F2421]">
                        {caseFilePayload.occurred_at
                          ? new Date(caseFilePayload.occurred_at).toLocaleString()
                          : "Not provided"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">Location</span>
                      <p className="mt-0.5 text-[#1F2421]">
                        {caseFilePayload.location || "Not provided"}
                        {caseFilePayload.location_accuracy_meters != null
                          ? ` (±${Math.round(caseFilePayload.location_accuracy_meters)}m)`
                          : ""}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">Device</span>
                      <p className="mt-0.5 text-[#1F2421]">
                        {caseFilePayload.device_description || "Not provided"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">IMEI (masked)</span>
                      <p className="mt-0.5 font-mono text-[#1F2421]">
                        {caseFilePayload.imei_masked || "Not provided"}
                      </p>
                    </div>
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">Coordinates</span>
                      {selectedCaseFile.coordinates ? (
                        <p className="mt-0.5 font-mono text-[#1F2421]">
                          {selectedCaseFile.coordinates.latitude.toFixed(5)},{" "}
                          {selectedCaseFile.coordinates.longitude.toFixed(5)}
                          <a
                            href={`https://www.openstreetmap.org/?mlat=${selectedCaseFile.coordinates.latitude}&mlon=${selectedCaseFile.coordinates.longitude}#map=16/${selectedCaseFile.coordinates.latitude}/${selectedCaseFile.coordinates.longitude}`}
                            target="_blank"
                            rel="noreferrer"
                            className="ml-2 text-[#4E6351] underline"
                          >
                            map
                          </a>
                        </p>
                      ) : (
                        <p className="mt-0.5 text-[#5F6862]">
                          {caseFilePayload.coordinates_available
                            ? "Available to authorized admins only"
                            : "Not provided"}
                        </p>
                      )}
                    </div>
                    <div className="rounded-xl bg-white/65 p-3">
                      <span className="text-[#5F6862]">Draft source</span>
                      <p className="mt-0.5 text-[#1F2421]">
                        {selectedCaseFile.draft_source || "pending"} • v
                        {selectedCaseFile.draft_version ?? "?"}
                        {selectedCaseFile.draft_created_at
                          ? ` • ${new Date(selectedCaseFile.draft_created_at).toLocaleString()}`
                          : ""}
                      </p>
                    </div>
                  </div>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-[#1F2421]">
                      Missing information
                    </h3>
                    {selectedCaseFile.missing_information.length === 0 ? (
                      <p className="text-xs text-[#5F6862]">
                        Core fields present; verify NID and purchase invoice before filing.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {selectedCaseFile.missing_information.map((item) => (
                          <span
                            key={item}
                            className="rounded-full bg-[#B58234]/10 px-2.5 py-1 text-[11px] text-[#8C6226]"
                          >
                            {item}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-[#60A5FA]/25 bg-[#60A5FA]/[0.06] p-3">
                    <h3 className="text-xs font-semibold text-[#1F2421]">Police filing pack</h3>
                    <p className="mt-1 text-[11px] text-[#2C322E]">
                      Device: {selectedCaseFile.device_name || caseFilePayload.device_description || "Not provided"} • IMEI:{" "}
                      {selectedCaseFile.imei_masked || caseFilePayload.imei_masked || "Not provided"}
                    </p>
                    <ul className="mt-2 space-y-1 text-[11px] text-[#2C322E]">
                      <li>• Guardian GD draft (copy or download the PDF above)</li>
                      <li>• Owner NID copy and original purchase invoice</li>
                      <li>• 15-digit IMEI from the box or invoice</li>
                      <li>• File at the nearest Thana or https://gd.police.gov.bd/</li>
                      <li>• Keep the GD receipt for SIM replacement and BTRC/NEIR follow-up</li>
                    </ul>
                    <p className="mt-2 text-[10px] text-[#5F6862]">
                      Reviewer approval is internal only. It does not submit a GD to the police; an
                      authorized person must file it and record the receipt.
                    </p>
                  </div>

                  {(caseFilePayload.actions_completed?.length ?? 0) > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-semibold text-[#1F2421]">
                        Protection actions completed
                      </h3>
                      <ul className="space-y-1 text-xs text-[#2C322E]">
                        {caseFilePayload.actions_completed?.map((action) => (
                          <li key={action}>• {action}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-[#1F2421]">
                      Timeline ({selectedCaseFile.timeline.length})
                    </h3>
                    {selectedCaseFile.timeline.length === 0 ? (
                      <p className="text-xs text-[#5F6862]">No timeline events recorded.</p>
                    ) : (
                      <div className="max-h-64 space-y-2 overflow-y-auto">
                        {selectedCaseFile.timeline.map((entry, index) => (
                          <div
                            key={`${entry.timestamp}-${index}`}
                            className="rounded-xl bg-white/65 px-3 py-2"
                          >
                            <p className="text-[11px] font-medium text-[#1F2421]">
                              <span className="font-mono text-[#4E6351]">{entry.event_type}</span>
                              <span className="ml-2 text-[#5F6862]">{entry.actor_role}</span>
                            </p>
                            <p className="text-xs text-[#2C322E]">{entry.note}</p>
                            <p className="mt-0.5 font-mono text-[10px] text-[#78817B]">
                              {new Date(entry.timestamp).toLocaleString()}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold text-[#1F2421]">Full draft</h3>
                    <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white/65 p-4 text-[11px] leading-relaxed text-[#2C322E]">
                      {selectedCaseFile.draft_text ||
                        "No draft text is available yet. The on-device draft will appear after the next sync."}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "audit" && (
          <div className="panel p-5">
            <div className="space-y-2 text-xs">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/65 px-4 py-3"
                >
                  <div>
                    <span className="font-mono font-semibold text-[#4E6351]">{log.action}</span>
                    <span className="ml-2 text-[#5F6862]">
                      by {log.actor_role} ({log.resource_type})
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#5F6862]">{log.created_at}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      {commandConfirmOpen && (
        <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#1F2421]/20 p-4 backdrop-blur-md">
          <div className="w-full max-w-md panel p-6 shadow-2xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold">Confirm Guard command</h2>
              <button
                onClick={() => setCommandConfirmOpen(false)}
                className="rounded-lg p-1 text-[#5F6862] hover:bg-[#1F2421]/[0.05] hover:text-[#1F2421]"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between rounded-xl bg-white/65 p-3">
                <span className="text-[#5F6862]">Device</span>
                <span className="font-medium text-[#1F2421]">
                  {deviceLabel(commandDeviceId)}
                </span>
              </div>
              <div className="flex justify-between rounded-xl bg-white/65 p-3">
                <span className="text-[#5F6862]">Command</span>
                <span className="font-mono text-[#4E6351]">{commandType}</span>
              </div>
              <div className="flex justify-between rounded-xl bg-white/65 p-3">
                <span className="text-[#5F6862]">Expires in</span>
                <span className="font-medium text-[#1F2421]">{commandExpiry} minutes</span>
              </div>
              <div className="rounded-xl bg-white/65 p-3">
                <span className="text-[#5F6862]">Reason</span>
                <p className="mt-1 text-[#1F2421]">{commandReason.trim()}</p>
              </div>
            </div>
            <p className="mt-4 rounded-xl border border-amber-500/30 bg-[#B58234]/10 p-3 text-[11px] text-[#8C6226]">
              This command is pushed to the device immediately when FCM is configured, otherwise
              it is queued for the next telemetry sync (up to{" "}
              {appConfig?.command_poll_minutes ?? 15} minutes). The command, reason, and your role
              are recorded in the audit log.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setCommandConfirmOpen(false)}
                className="rounded-xl border border-[#1F2421]/[0.08] px-4 py-2 text-xs text-[#5F6862] hover:border-[#1F2421]/[0.12] hover:text-[#1F2421]"
              >
                Cancel
              </button>
              <button
                onClick={submitGuardCommand}
                disabled={commandBusy}
                className="flex items-center gap-2 rounded-xl bg-[#5F7562] px-4 py-2 text-xs font-semibold text-[#FAFBF9] hover:brightness-105 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {commandBusy ? "Queueing..." : "Confirm & queue"}
              </button>
            </div>
          </div>
        </div>
      )}

      {SHOW_LIVE_EMERGENCY_ALERTS && (
        <EmergencyMode
          emergencies={liveMap?.emergencies ?? []}
          devices={guardDevices}
          events={guardEvents}
          commands={commands}
          token={token}
          isAdmin={isAdmin}
          onOpenLiveMap={() => setTab("live")}
          onOpenIncident={openIncidentById}
          onOpenGuard={openGuardDevice}
          onRefresh={() => loadAllData(token)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        incidents={incidents}
        guardDevices={guardDevices}
        users={users}
        onNavigate={setTab}
        onOpenIncident={selectIncident}
        onOpenCaseFile={openCaseFile}
        onRefresh={() => loadAllData(token)}
      />

      <AiCopilot token={token} />
    </div>
  );
}
