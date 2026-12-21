import { useState, useEffect, useCallback, useRef } from "react";
import type { User } from "../App";

interface Session {
  id: number;
  sourceType?: "all" | "google_maps" | "nfx_signal" | "linkedin_xray" | "vc_websites" | "web_investors";
  niches: string[];
  cities: string[];
  country: string;
  countries: string[];
  maxReviews: number;
  targetVolume: number;
  status: "running" | "completed" | "failed" | "paused";
  leadsCount: number;
  emailCount: number;
  startedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
  leadsPerMinute?: number;
}

interface Lead {
  id: number;
  sourceType?: string;
  niche: string;
  city: string;
  country: string;
  name: string;
  phone: string | null;
  website: string | null;
  rating: string | null;
  reviewsCount: number | null;
  address: string | null;
  email: string | null;
  emailVerified: number;
  emailSource?: string | null;
  emailStatus?: string | null;
  emailType?: string | null;
  contactName?: string | null;
  contactRole?: string | null;
  contactPhone?: string | null;
  businessStarted?: string | null;
  yearsInBusiness?: number | null;
  pitchFormUrl?: string | null;
  hasPitchForm?: number;
  mapsUrl: string | null;
  roleTitle?: string | null;
  firmName?: string | null;
  linkedinUrl?: string | null;
  twitterUrl?: string | null;
  crunchbaseUrl?: string | null;
  angellistUrl?: string | null;
  investorType?: string | null;
  stages?: string | null;
  sectors?: string | null;
  checkSize?: string | null;
  fundSize?: string | null;
  bio?: string | null;
  geoFocus?: string | null;
}

const SOURCE_BADGES: Record<string, { label: string; cls: string }> = {
  all:           { label: "All Sources", cls: "bg-lime-500/20 text-lime-300 border-lime-500/30" },
  web_investors: { label: "Web Scan",   cls: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30" },
  nfx_signal:    { label: "NFX Signal", cls: "bg-purple-500/20 text-purple-300 border-purple-500/30" },
  linkedin_xray: { label: "LinkedIn",   cls: "bg-sky-500/20 text-sky-300 border-sky-500/30" },
  vc_websites:   { label: "VC Sites",   cls: "bg-amber-500/20 text-amber-300 border-amber-500/30" },
  google_maps:   { label: "Maps",       cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" },
};

const EMAIL_STATUS_BADGES: Record<string, { label: string; cls: string; title: string }> = {
  smtp_verified: { label: "SMTP",      cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30", title: "SMTP RCPT TO accepted" },
  catch_all:     { label: "Catch-all", cls: "bg-yellow-500/20 text-yellow-300 border-yellow-500/30",   title: "Domain MX active (catch-all server)" },
  mx_verified:   { label: "MX",        cls: "bg-green-500/20 text-green-300 border-green-500/30",       title: "Valid syntax + DNS MX active" },
  invalid:       { label: "Invalid",   cls: "bg-red-500/20 text-red-300 border-red-500/30",           title: "Invalid domain/mailbox" },
};

interface Stats {
  totalLeads: number;
  totalEmails: number;
  totalPhones: number;
  verifiedEmails: number;
  totalReviews: number;
  avgReviews: number;
  withWebsite: number;
  peopleNamed?: number;
  directPhones?: number;
  withFounded?: number;
}

interface Props { user: User; onLogout: () => void; onNewScrape: () => void; }

const LEADS_PER_PAGE = 50;
const fmt  = (n: number | null | undefined) => (n ?? 0).toLocaleString();
const pct  = (n: number, d: number) => d ? Math.round((n / d) * 100) + "%" : "0%";

function timeAgo(iso: string) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return m + "m ago";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "h ago";
  return Math.floor(h / 24) + "d ago";
}

function etaStr(remaining: number, lpm: number): string {
  if (!lpm || lpm <= 0 || remaining <= 0) return "—";
  const mins = Math.ceil(remaining / lpm);
  if (mins < 60) return mins + " min";
  return Math.floor(mins / 60) + "h " + (mins % 60) + "m";
}

// ── Animated number hook ─────────────────────────────────────────────────────
function useAnimNum(target: number, ms = 500): number {
  const [cur, setCur] = useState(target);
  const prev = useRef(target);
  useEffect(() => {
    if (prev.current === target) return;
    const start = prev.current, diff = target - start, t0 = performance.now();
    const raf = (ts: number) => {
      const p = Math.min(1, (ts - t0) / ms);
      setCur(Math.round(start + diff * p));
      if (p < 1) requestAnimationFrame(raf); else prev.current = target;
    };
    requestAnimationFrame(raf);
  }, [target, ms]);
  return cur;
}

// ── SVG Speedometer ──────────────────────────────────────────────────────────
function Speedometer({ lpm, maxLpm = 30 }: { lpm: number; maxLpm?: number }) {
  const frac = Math.min(1, Math.max(0, lpm / maxLpm));
  const cx = 100, cy = 105, R = 82, needleLen = 68;

  // Full arc: from 210° to 330° (going clockwise over the top = 240° sweep)
  // We'll use 180° (semi-circle): from 180° to 360° in SVG coords
  // 9 o'clock = 180deg, 12 o'clock = 270deg, 3 o'clock = 0/360deg
  const toXY = (svgDeg: number, r = R) => {
    const rad = (svgDeg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)] as [number, number];
  };

  // Background arc: 9 o'clock (180°) → 3 o'clock (360°), going clockwise over the top
  const [bx1, by1] = toXY(180);
  const [bx2, by2] = toXY(360);

  // Colored arc up to current needle
  const currentDeg = 180 + frac * 180; // 180°=left, 270°=top, 360°=right
  const [ax2, ay2] = toXY(currentDeg);
  const arcLargeFlag = frac > 0.5 ? 1 : 0;

  // Needle rotation: -90° = 9 o'clock (speed 0), +90° = 3 o'clock (max speed)
  const needleAngle = -90 + frac * 180;
  const [tx, ty] = toXY(currentDeg, needleLen);

  // Color based on speed
  const color = frac < 0.35 ? "#22c55e" : frac < 0.65 ? "#eab308" : frac < 0.85 ? "#f97316" : "#ef4444";

  // Tick marks at 0, 25, 50, 75, 100%
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const d = 180 + f * 180;
    const [x1, y1] = toXY(d, R - 8);
    const [x2, y2] = toXY(d, R + 2);
    return { x1, y1, x2, y2, label: Math.round(f * maxLpm), labelPos: toXY(d, R + 16) };
  });

  return (
    <svg viewBox="0 0 200 120" className="w-36 h-24 shrink-0">
      {/* Gradient defs */}
      <defs>
        <radialGradient id="needleGlow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="white" stopOpacity="0.8" />
          <stop offset="100%" stopColor="white" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Background arc */}
      <path
        d={`M ${bx1.toFixed(1)} ${by1.toFixed(1)} A ${R} ${R} 0 0 1 ${bx2.toFixed(1)} ${by2.toFixed(1)}`}
        fill="none" stroke="#1f2937" strokeWidth="10" strokeLinecap="round"
      />

      {/* Speed fill arc */}
      {frac > 0.01 && (
        <path
          d={`M ${bx1.toFixed(1)} ${by1.toFixed(1)} A ${R} ${R} 0 ${arcLargeFlag} 1 ${ax2.toFixed(1)} ${ay2.toFixed(1)}`}
          fill="none" stroke={color} strokeWidth="10" strokeLinecap="round"
          style={{ transition: "d 0.6s cubic-bezier(0.25,0.46,0.45,0.94), stroke 0.6s" }}
        />
      )}

      {/* Ticks */}
      {ticks.map(({ x1, y1, x2, y2 }, i) => (
        <line key={i} x1={x1.toFixed(1)} y1={y1.toFixed(1)} x2={x2.toFixed(1)} y2={y2.toFixed(1)}
          stroke="#374151" strokeWidth={i === 0 || i === 2 || i === 4 ? 2 : 1} />
      ))}

      {/* Label: 0 */}
      <text x="14" y={cy + 14} fill="#4b5563" fontSize="7.5" textAnchor="middle">0</text>
      {/* Label: max */}
      <text x="186" y={cy + 14} fill="#4b5563" fontSize="7.5" textAnchor="middle">{maxLpm}+</text>

      {/* Needle */}
      <line
        x1={cx} y1={cy}
        x2={tx.toFixed(1)} y2={ty.toFixed(1)}
        stroke="white" strokeWidth="2.5" strokeLinecap="round"
        style={{ transition: "x2 0.6s cubic-bezier(0.25,0.46,0.45,0.94), y2 0.6s cubic-bezier(0.25,0.46,0.45,0.94)" }}
      />

      {/* Center cap */}
      <circle cx={cx} cy={cy} r="5" fill="#374151" />
      <circle cx={cx} cy={cy} r="3" fill={frac > 0.01 ? color : "#6b7280"} style={{ transition: "fill 0.6s" }} />

      {/* Speed label */}
      <text x={cx} y={cy + 22} fill="white" fontSize="13" fontWeight="bold" textAnchor="middle" className="tabular-nums">
        {lpm}
      </text>
      <text x={cx} y={cy + 33} fill="#6b7280" fontSize="7" textAnchor="middle">leads/min</text>
    </svg>
  );
}

export default function Dashboard({ user, onLogout, onNewScrape }: Props) {
  const [sessions, setSessions]           = useState<Session[]>([]);
  const [loading, setLoading]             = useState(true);
  const [selectedId, setSelectedId]       = useState<number | null>(null);
  const [leads, setLeads]                 = useState<Lead[]>([]);
  const [leadsPage, setLeadsPage]         = useState(1);
  const [leadsTotal, setLeadsTotal]       = useState(0);
  const [leadsLoading, setLeadsLoading]   = useState(false);
  const [stats, setStats]                 = useState<Stats | null>(null);
  const [exporting, setExporting]         = useState(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [searchQ, setSearchQ]             = useState("");
  const [debouncedQ, setDebouncedQ]       = useState("");
  const [searchResults, setSearchResults] = useState<Lead[]>([]);
  const [searchTotal, setSearchTotal]     = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [serverIp, setServerIp]           = useState<string | null>(null);
  const [pitchFormOnly, setPitchFormOnly] = useState(false);
  const [hasEmailOnly, setHasEmailOnly]   = useState(false);
  const [contactOnly, setContactOnly]     = useState(false);
  const [investorTypeFilter, setInvestorTypeFilter] = useState("");
  const [geoFocusFilter, setGeoFocusFilter] = useState("");
  const [verifyingEmails, setVerifyingEmails] = useState(false);
  const [enrichingContacts, setEnrichingContacts] = useState(false);
  const [enrichSummary, setEnrichSummary] = useState<{
    processed: number; people: number; directPhones: number; founded: number; emails: number;
  } | null>(null);
  const [verifySummary, setVerifySummary] = useState<{
    checked: number; valid: number; smtpVerified: number; catchAll: number; invalid: number;
  } | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const autoSelectedRef = useRef(false);

  const animLeads  = useAnimNum(stats?.totalLeads  ?? 0);
  const animEmails = useAnimNum(stats?.totalEmails ?? 0);
  const animPhones = useAnimNum(stats?.totalPhones ?? 0);

  // Fetch server IP once on mount
  useEffect(() => {
    fetch("/api/server-ip").then((r) => r.json()).then((d: { ip: string }) => setServerIp(d.ip)).catch(() => {});
  }, []);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(searchQ), 380);
    return () => clearTimeout(t);
  }, [searchQ]);

  useEffect(() => {
    if (debouncedQ.length < 2) { setSearchResults([]); setSearchTotal(0); return; }
    setSearchLoading(true);
    fetch(`/api/leads/search?q=${encodeURIComponent(debouncedQ)}&limit=100`, {
      headers: { "x-user-id": String(user.id) },
    })
      .then((r) => r.json())
      .then((d) => { setSearchResults(d.leads ?? []); setSearchTotal(d.total ?? 0); })
      .finally(() => setSearchLoading(false));
  }, [debouncedQ, user.id]);

  const fetchSessions = useCallback(async () => {
    const r = await fetch("/api/sessions", { headers: { "x-user-id": String(user.id) } });
    const d = await r.json();
    if (Array.isArray(d.sessions)) setSessions(d.sessions);
    setLoading(false);
  }, [user.id]);

  const fetchStats = useCallback(async () => {
    const r = await fetch("/api/stats", { headers: { "x-user-id": String(user.id) } });
    setStats(await r.json());
  }, [user.id]);

  const fetchLeads = useCallback(async (
    sid: number,
    page: number,
    pitchOnly = pitchFormOnly,
    emailOnly = hasEmailOnly,
    invType = investorTypeFilter,
    geo = geoFocusFilter,
    withContact = contactOnly,
  ) => {
    setLeadsLoading(true);
    const qs = new URLSearchParams({
      page: String(page),
      limit: String(LEADS_PER_PAGE),
      ...(pitchOnly ? { pitchFormOnly: "true" } : {}),
      ...(emailOnly ? { hasEmail: "true" } : {}),
      ...(withContact ? { contactOnly: "true" } : {}),
      ...(invType ? { investorType: invType } : {}),
      ...(geo ? { geoFocus: geo } : {}),
    });
    const r  = await fetch(`/api/sessions/${sid}/leads?${qs.toString()}`, {
      headers: { "x-user-id": String(user.id) },
    });
    const d  = await r.json();
    setLeads(d.leads ?? []);
    setLeadsTotal(d.total ?? 0);
    setLeadsLoading(false);
  }, [user.id, pitchFormOnly, hasEmailOnly, contactOnly, investorTypeFilter, geoFocusFilter]);

  useEffect(() => { fetchSessions(); fetchStats(); }, [fetchSessions, fetchStats]);

  // Auto-select latest session on initial load so leads appear right away
  useEffect(() => {
    if (!autoSelectedRef.current && selectedId === null && sessions.length > 0) {
      autoSelectedRef.current = true;
      setSelectedId(sessions[0].id);
      fetchLeads(sessions[0].id, 1);
    }
  }, [sessions, selectedId, fetchLeads]);

  // Poll while any session is active
  useEffect(() => {
    if (!sessions.some((s) => s.status === "running" || s.status === "paused")) return;
    const t = setInterval(() => { fetchSessions(); fetchStats(); }, 4000);
    return () => clearInterval(t);
  }, [sessions, fetchSessions, fetchStats]);

  // WebSocket — instant updates
  useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws    = new WebSocket(`${proto}://${location.host}/ws`);
    wsRef.current = ws;
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "session_update") {
          setSessions((prev) => prev.map((s) =>
            s.id === msg.sessionId
              ? { ...s, leadsCount: msg.leadsCount, emailCount: msg.emailCount,
                  status: msg.status, leadsPerMinute: msg.leadsPerMinute }
              : s,
          ));
          if (msg.sessionId === selectedId) fetchLeads(msg.sessionId, leadsPage);
          fetchStats();
        }
      } catch {}
    };
    return () => ws.close();
  }, [selectedId, leadsPage, fetchLeads, fetchStats]);

  const selectSession = (id: number) => {
    setSelectedId(id); setLeadsPage(1); setSearchQ(""); setVerifySummary(null); setEnrichSummary(null);
    fetchLeads(id, 1, pitchFormOnly, hasEmailOnly, investorTypeFilter, geoFocusFilter, contactOnly);
  };

  const togglePitchFormFilter = () => {
    const next = !pitchFormOnly;
    setPitchFormOnly(next);
    setLeadsPage(1);
    if (selectedId !== null) fetchLeads(selectedId, 1, next, hasEmailOnly, investorTypeFilter, geoFocusFilter, contactOnly);
  };

  const toggleHasEmailFilter = () => {
    const next = !hasEmailOnly;
    setHasEmailOnly(next);
    setLeadsPage(1);
    if (selectedId !== null) fetchLeads(selectedId, 1, pitchFormOnly, next, investorTypeFilter, geoFocusFilter, contactOnly);
  };

  const toggleContactFilter = () => {
    const next = !contactOnly;
    setContactOnly(next);
    setLeadsPage(1);
    if (selectedId !== null) fetchLeads(selectedId, 1, pitchFormOnly, hasEmailOnly, investorTypeFilter, geoFocusFilter, next);
  };

  const changeInvestorTypeFilter = (val: string) => {
    setInvestorTypeFilter(val);
    setLeadsPage(1);
    if (selectedId !== null) fetchLeads(selectedId, 1, pitchFormOnly, hasEmailOnly, val, geoFocusFilter, contactOnly);
  };

  const changeGeoFocusFilter = (val: string) => {
    setGeoFocusFilter(val);
    setLeadsPage(1);
    if (selectedId !== null) fetchLeads(selectedId, 1, pitchFormOnly, hasEmailOnly, investorTypeFilter, val, contactOnly);
  };

  const verifySessionEmails = async (sid: number) => {
    setVerifyingEmails(true);
    setVerifySummary(null);
    try {
      const r = await fetch(`/api/sessions/${sid}/verify-emails`, {
        method: "POST",
        headers: { "x-user-id": String(user.id) },
      });
      if (r.ok) {
        const d = await r.json();
        setVerifySummary(d);
        await Promise.all([fetchLeads(sid, leadsPage, pitchFormOnly), fetchStats()]);
      }
    } finally {
      setVerifyingEmails(false);
    }
  };

  // Backfill real owner/founder names, direct phones, founding years and
  // personal emails for leads scraped before people-first enrichment existed.
  const enrichContacts = async (sid: number) => {
    setEnrichingContacts(true);
    setEnrichSummary(null);
    try {
      const r = await fetch("/api/leads/contact-enrich", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": String(user.id) },
        body: JSON.stringify({ sessionId: sid, batchSize: 200 }),
      });
      if (r.ok) {
        const d = await r.json();
        setEnrichSummary(d);
        setLeadsPage(1);
        await Promise.all([
          fetchLeads(sid, 1, pitchFormOnly, hasEmailOnly, investorTypeFilter, geoFocusFilter, contactOnly),
          fetchStats(),
        ]);
      }
    } finally {
      setEnrichingContacts(false);
    }
  };

  // Session controls
  const sessionAction = async (sid: number, action: "abort" | "pause" | "resume" | "restart") => {
    setActionLoading(`${action}-${sid}`);
    try {
      const r = await fetch(`/api/sessions/${sid}/${action}`, {
        method: "POST",
        headers: { "x-user-id": String(user.id) },
      });
      const d = await r.json();
      if (action === "restart" && d.session) {
        setSessions((prev) => [d.session, ...prev]);
        selectSession(d.session.id);
      } else {
        await fetchSessions();
      }
    } finally {
      setActionLoading(null);
    }
  };

  const downloadCSV = async (sid: number, emailOnly = false) => {
    const params = new URLSearchParams();
    if (emailOnly) params.set("emailOnly", "true");
    if (pitchFormOnly) params.set("pitchFormOnly", "true");
    const qs   = params.toString() ? `?${params.toString()}` : "";
    const r    = await fetch(`/api/sessions/${sid}/download${qs}`, { headers: { "x-user-id": String(user.id) } });
    const blob = await r.blob();
    const cd   = r.headers.get("Content-Disposition") ?? "";
    const name = cd.match(/filename="(.+)"/)?.[1] ?? `leads_${sid}.csv`;
    const url  = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: name }).click();
    URL.revokeObjectURL(url);
  };

  const exportAll = async (emailOnly = false) => {
    setExporting(true);
    try {
      const qs = emailOnly ? "?emailOnly=true" : "";
      const r  = await fetch(`/api/leads/export${qs}`, { headers: { "x-user-id": String(user.id) } });
      if (!r.ok) { alert("No leads to export yet"); return; }
      const blob = await r.blob();
      const cd   = r.headers.get("Content-Disposition") ?? "";
      const name = cd.match(/filename="(.+)"/)?.[1] ?? `all_leads_${new Date().toISOString().slice(0, 10)}.csv`;
      const url  = URL.createObjectURL(blob);
      Object.assign(document.createElement("a"), { href: url, download: name }).click();
      URL.revokeObjectURL(url);
    } finally { setExporting(false); }
  };

  const activeSessions  = sessions.filter((s) => s.status === "running");
  const pausedList      = sessions.filter((s) => s.status === "paused");
  const isSearchMode    = debouncedQ.length >= 2;
  const displayLeads    = isSearchMode ? searchResults : leads;
  const selectedSession = sessions.find((s) => s.id === selectedId);

  // Pick the gauge session: selected if running/paused, else first running
  const gaugeSession = (selectedSession?.status === "running" || selectedSession?.status === "paused")
    ? selectedSession
    : activeSessions[0] ?? pausedList[0];

  const lpm        = gaugeSession?.leadsPerMinute ?? 0;
  const progressPct = gaugeSession
    ? Math.min(100, Math.round((gaugeSession.leadsCount / Math.max(1, gaugeSession.targetVolume)) * 100))
    : 0;
  const remaining = gaugeSession ? Math.max(0, gaugeSession.targetVolume - gaugeSession.leadsCount) : 0;

  const kpis = stats ? [
    { label: "Total Leads",     value: animLeads,          sub: sessions.length + " sessions",                           color: "text-green-400",   bg: "bg-green-500/10"   },
    { label: "People Named",    value: stats.peopleNamed ?? 0, sub: pct(stats.peopleNamed ?? 0, stats.totalLeads) + " have a person", color: "text-teal-400", bg: "bg-teal-500/10" },
    { label: "Direct Phones",   value: stats.directPhones ?? 0, sub: pct(stats.directPhones ?? 0, stats.totalLeads) + " personal lines", color: "text-fuchsia-400", bg: "bg-fuchsia-500/10" },
    { label: "Founding Years",  value: stats.withFounded ?? 0, sub: pct(stats.withFounded ?? 0, stats.totalLeads) + " dated", color: "text-amber-400", bg: "bg-amber-500/10" },
    { label: "Emails Found",    value: animEmails,         sub: pct(stats.totalEmails, stats.totalLeads) + " rate",      color: "text-blue-400",    bg: "bg-blue-500/10"    },
    { label: "Verified Emails", value: stats.verifiedEmails, sub: pct(stats.verifiedEmails, stats.totalEmails) + " verified", color: "text-emerald-400", bg: "bg-emerald-500/10" },
    { label: "Phones Found",    value: animPhones,         sub: pct(stats.totalPhones, stats.totalLeads) + " rate",      color: "text-purple-400",  bg: "bg-purple-500/10"  },
    { label: "Active Scrapes",  value: activeSessions.length + pausedList.length, sub: sessions.filter((s) => s.status === "completed").length + " completed", color: activeSessions.length > 0 ? "text-yellow-400" : "text-[hsl(var(--muted-foreground))]", bg: activeSessions.length > 0 ? "bg-yellow-500/10" : "bg-[hsl(var(--muted))]" },
  ] : [];

  const statusColor = (s: Session["status"]) =>
    s === "running" ? "text-yellow-400" : s === "paused" ? "text-blue-400" : s === "completed" ? "text-green-400" : "text-red-400";
  const statusDot = (s: Session["status"]) =>
    s === "running" ? "bg-yellow-400 animate-pulse" : s === "paused" ? "bg-blue-400" : s === "completed" ? "bg-green-400" : "bg-red-400";

  return (
    <div className="min-h-screen bg-[hsl(var(--background))] text-gray-100 flex flex-col">

      {/* Header */}
      <header className="sticky top-0 z-50 bg-[hsl(var(--card))]/95 backdrop-blur border-b border-[hsl(var(--border))] px-3 py-2.5 shrink-0">
        <div className="max-w-7xl mx-auto flex items-center gap-2">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-7 h-7 bg-green-500 rounded-lg flex items-center justify-center">
              <svg className="w-4 h-4 text-[hsl(var(--foreground))]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
              </svg>
            </div>
            <span className="font-bold text-[hsl(var(--foreground))] text-sm hidden sm:block">Lead Finder</span>
          </div>

          {activeSessions.length > 0 && (
            <div className="flex items-center gap-1.5 bg-yellow-500/10 border border-yellow-500/20 rounded-full px-2.5 py-1">
              <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse" />
              <span className="text-yellow-400 text-xs font-medium">{activeSessions.length} scraping</span>
            </div>
          )}
          {pausedList.length > 0 && (
            <div className="flex items-center gap-1.5 bg-blue-500/10 border border-blue-500/20 rounded-full px-2.5 py-1">
              <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
              <span className="text-blue-400 text-xs font-medium">{pausedList.length} paused</span>
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5">
            {serverIp && (
              <span data-testid="text-server-ip"
                className="hidden md:flex items-center gap-1 px-2 py-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-xs text-[hsl(var(--muted-foreground))] font-mono">
                <svg className="w-3 h-3 text-green-400 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <circle cx="10" cy="10" r="3"/>
                </svg>
                {serverIp}
              </span>
            )}
            <span className="text-[hsl(var(--muted-foreground))] text-xs hidden lg:block truncate max-w-[160px]">{user.email}</span>
            <button onClick={onNewScrape} data-testid="btn-new-scrape"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-[hsl(var(--primary))] hover:opacity-90 text-[hsl(var(--foreground))] text-xs font-semibold rounded-lg transition">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/>
              </svg>
              <span className="hidden sm:inline">New Scrape</span>
            </button>
            <button onClick={() => exportAll(true)} disabled={exporting} data-testid="btn-export-emails"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-[hsl(var(--primary)/0.85)] hover:bg-[hsl(var(--primary))] text-[hsl(var(--foreground))] text-xs rounded-lg border border-[hsl(var(--primary)/0.4)] transition disabled:opacity-50">
              <svg className={`w-3.5 h-3.5 ${exporting ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {exporting
                  ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                  : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>}
              </svg>
              <span className="hidden sm:inline">Export Emails</span>
            </button>
            <button onClick={() => exportAll(false)} disabled={exporting} data-testid="btn-export-all"
              className="flex items-center gap-1 px-2.5 py-1.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--foreground)/0.85)] text-xs rounded-lg border border-[hsl(var(--border))] transition disabled:opacity-50">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
              </svg>
              <span className="hidden sm:inline">Export All</span>
            </button>
            <button onClick={onLogout} data-testid="btn-logout"
              className="p-1.5 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] rounded-lg border border-[hsl(var(--border))] transition">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/>
              </svg>
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto w-full px-3 py-4 flex-1 space-y-4">

        {/* KPI Cards */}
        {!loading && stats && (
          <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2 sm:gap-3">
            {kpis.map(({ label, value, sub, color, bg }) => (
              <div key={label} className={`${bg} rounded-xl border border-white/10 px-3 py-3 min-w-0`}>
                <p className="text-[11px] sm:text-xs text-[hsl(var(--muted-foreground))] truncate mb-1">{label}</p>
                <p className={`text-base sm:text-lg font-bold ${color} leading-none tabular-nums`}>{fmt(typeof value === "number" ? value : 0)}</p>
                <p className="text-[10px] sm:text-xs text-[hsl(var(--muted-foreground))]/80 mt-1 truncate">{sub}</p>
              </div>
            ))}
          </div>
        )}

        {/* Live Speedometer Panel */}
        {gaugeSession && (
          <div className="bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl p-4">
            <div className="flex flex-col sm:flex-row sm:items-start gap-4">

              {/* Animated SVG speedometer */}
              <div className="flex justify-center sm:justify-start shrink-0">
                <Speedometer lpm={lpm} maxLpm={30} />
              </div>

              {/* Info + controls */}
              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`w-2 h-2 rounded-full ${statusDot(gaugeSession.status)}`} />
                  <span className={`text-xs font-bold ${statusColor(gaugeSession.status)}`}>
                    {gaugeSession.status === "paused" ? "PAUSED" : "SCRAPING"}
                  </span>
                  <span className="text-xs text-[hsl(var(--foreground)/0.85)] font-medium truncate max-w-[220px] sm:max-w-none">
                    {(gaugeSession.niches ?? []).slice(0, 3).join(", ")}
                  </span>
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">·</span>
                  <span className="text-xs text-[hsl(var(--muted-foreground))] truncate">{(gaugeSession.countries ?? []).join(", ")}</span>
                </div>

                {/* Progress bar */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-3 text-xs text-[hsl(var(--muted-foreground))]">
                    <span className="tabular-nums">{fmt(gaugeSession.leadsCount)} / {fmt(gaugeSession.targetVolume)} leads</span>
                    <span className="text-[hsl(var(--muted-foreground))] tabular-nums shrink-0">ETA {etaStr(remaining, lpm)}</span>
                  </div>
                  <div className="h-2 bg-[hsl(var(--muted))] rounded-full overflow-hidden relative">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${progressPct}%`,
                        background: progressPct > 0 ? "linear-gradient(90deg,#22c55e,#16a34a)" : "transparent",
                        transition: "width 0.7s ease",
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    <span className="text-blue-400 tabular-nums">{fmt(gaugeSession.emailCount)} emails</span>
                    <span className="text-[hsl(var(--muted-foreground))]">{progressPct}% done</span>
                    <span className="text-[hsl(var(--muted-foreground))] tabular-nums">{fmt(remaining)} remaining</span>
                  </div>
                </div>

                {/* Session controls */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {gaugeSession.status === "running" && (
                    <>
                      <button
                        data-testid={`btn-pause-${gaugeSession.id}`}
                        disabled={!!actionLoading}
                        onClick={() => sessionAction(gaugeSession.id, "pause")}
                        className="flex items-center gap-1 px-2.5 py-1 bg-blue-600/20 hover:bg-blue-600/40 text-blue-400 text-xs rounded-lg border border-blue-500/30 transition disabled:opacity-50"
                      >
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zM7 8a1 1 0 012 0v4a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v4a1 1 0 102 0V8a1 1 0 00-1-1z" clipRule="evenodd"/>
                        </svg>
                        Pause
                      </button>
                      <button
                        data-testid={`btn-abort-${gaugeSession.id}`}
                        disabled={!!actionLoading}
                        onClick={() => sessionAction(gaugeSession.id, "abort")}
                        className="flex items-center gap-1 px-2.5 py-1 bg-red-600/20 hover:bg-red-600/40 text-red-400 text-xs rounded-lg border border-red-500/30 transition disabled:opacity-50"
                      >
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd"/>
                        </svg>
                        Abort
                      </button>
                    </>
                  )}
                  {gaugeSession.status === "paused" && (
                    <>
                      <button
                        data-testid={`btn-resume-${gaugeSession.id}`}
                        disabled={!!actionLoading}
                        onClick={() => sessionAction(gaugeSession.id, "resume")}
                        className="flex items-center gap-1 px-2.5 py-1 bg-green-600/20 hover:bg-green-600/40 text-green-400 text-xs rounded-lg border border-green-500/30 transition disabled:opacity-50"
                      >
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z" clipRule="evenodd"/>
                        </svg>
                        Resume
                      </button>
                      <button
                        data-testid={`btn-abort-paused-${gaugeSession.id}`}
                        disabled={!!actionLoading}
                        onClick={() => sessionAction(gaugeSession.id, "abort")}
                        className="flex items-center gap-1 px-2.5 py-1 bg-red-600/20 hover:bg-red-600/40 text-red-400 text-xs rounded-lg border border-red-500/30 transition disabled:opacity-50"
                      >
                        <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd"/>
                        </svg>
                        Abort
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {loading && (
          <div className="h-20 flex items-center justify-center text-[hsl(var(--muted-foreground))] text-sm gap-2">
            <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            Loading…
          </div>
        )}

        {/* Main Layout */}
        <div className="flex gap-3">

          {/* Session sidebar */}
          <div className="w-60 shrink-0 space-y-2 hidden md:block">
            <h2 className="text-xs font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider px-1">Sessions</h2>
            {sessions.length === 0 && !loading && (
              <p className="text-xs text-[hsl(var(--muted-foreground))] px-1">No sessions yet — start a scrape!</p>
            )}
            <div className="space-y-1.5 max-h-[calc(100vh-400px)] overflow-y-auto pr-1">
              {sessions.map((s) => {
                const pctDone = Math.min(100, Math.round((s.leadsCount / Math.max(1, s.targetVolume)) * 100));
                return (
                  <button key={s.id} data-testid={`session-${s.id}`} onClick={() => selectSession(s.id)}
                    className={`w-full text-left rounded-xl border px-3 py-2.5 transition-all ${
                      selectedId === s.id ? "border-green-500/50 bg-green-500/8" : "border-[hsl(var(--border))] bg-[hsl(var(--card))]/60 hover:border-[hsl(var(--border))]"}`}>
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full ${statusDot(s.status)}`} />
                        <span className={`text-xs font-semibold ${statusColor(s.status)}`}>
                          {s.status === "paused" ? "paused" : s.status === "running" ? "running" : s.status === "completed" ? "done" : "failed"}
                        </span>
                        {s.sourceType && SOURCE_BADGES[s.sourceType] && (
                          <span className={`px-1.5 py-0.2 rounded text-[10px] border ${SOURCE_BADGES[s.sourceType].cls}`}>
                            {SOURCE_BADGES[s.sourceType].label}
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">{timeAgo(s.startedAt)}</span>
                    </div>
                    <p className="text-xs text-[hsl(var(--foreground)/0.85)] font-medium truncate">
                      {(s.niches ?? []).slice(0, 2).join(", ")}{(s.niches ?? []).length > 2 ? " …" : ""}
                    </p>
                    <p className="text-xs text-[hsl(var(--muted-foreground))] truncate mt-0.5">{(s.countries ?? []).join(", ")}</p>
                    <div className="flex items-center gap-2 mt-1.5">
                      <span className="text-xs text-[hsl(var(--foreground))] font-bold tabular-nums">{fmt(s.leadsCount)}</span>
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">leads</span>
                      <span className="text-xs text-blue-400 tabular-nums">{fmt(s.emailCount)} em</span>
                    </div>
                    {(s.status === "running" || s.status === "paused") && (
                      <div className="mt-1.5 h-1 bg-[hsl(var(--muted))] rounded-full overflow-hidden">
                        <div className="h-full bg-green-500 rounded-full" style={{ width: `${pctDone}%`, transition: "width 0.7s ease" }} />
                      </div>
                    )}
                    {s.status === "running" && s.leadsPerMinute !== undefined && (
                      <p className="text-xs text-yellow-400/70 mt-1 tabular-nums">{s.leadsPerMinute} leads/min</p>
                    )}
                    {/* Restart button for failed sessions */}
                    {(s.status === "failed" || s.status === "completed") && (
                      <button
                        data-testid={`btn-restart-${s.id}`}
                        disabled={!!actionLoading}
                        onClick={(e) => { e.stopPropagation(); sessionAction(s.id, "restart"); }}
                        className="mt-1.5 flex items-center gap-1 px-2 py-0.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] text-xs rounded border border-[hsl(var(--border))] transition disabled:opacity-40"
                      >
                        <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                        </svg>
                        Relaunch
                      </button>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Lead table area */}
          <div className="flex-1 min-w-0 space-y-3">

            {/* Mobile session picker */}
            <div className="md:hidden">
              <select data-testid="select-session" value={selectedId ?? ""}
                onChange={(e) => e.target.value && selectSession(Number(e.target.value))}
                className="w-full bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] text-xs rounded-lg px-3 py-2">
                <option value="">Select a session…</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{s.status}] {(s.niches ?? []).slice(0, 2).join(", ")} — {fmt(s.leadsCount)} leads
                  </option>
                ))}
              </select>
            </div>

            {/* Search + download row */}
            {sessions.length > 0 && (
              <div className="flex items-center gap-2">
                <div className="relative flex-1 max-w-sm">
                  <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
                  </svg>
                  <input data-testid="input-search"
                    placeholder="Search name, firm, role, email, sector…"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    className="w-full pl-8 pr-7 py-2 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-[hsl(var(--foreground))] placeholder-gray-600 text-xs focus:outline-none focus:ring-2 focus:ring-green-500/40 transition"
                  />
                  {searchQ && (
                    <button onClick={() => setSearchQ("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground)/0.85)]">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"/>
                      </svg>
                    </button>
                  )}
                </div>
                {isSearchMode && (
                  <span className="text-xs text-[hsl(var(--muted-foreground))] shrink-0">{searchLoading ? "…" : fmt(searchTotal) + " results"}</span>
                )}
                {selectedSession && !isSearchMode && (
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    <select
                      data-testid={`select-investor-type-${selectedSession.id}`}
                      value={investorTypeFilter}
                      onChange={(e) => changeInvestorTypeFilter(e.target.value)}
                      className="px-2 py-2 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--foreground)/0.85)] text-xs rounded-lg focus:outline-none focus:ring-1 focus:ring-[hsl(var(--primary)/0.35)] min-w-0"
                    >
                      <option value="">All Investor Types</option>
                      <option value="VC">VC Firm</option>
                      <option value="Angel">Angel Investor</option>
                      <option value="Micro VC">Micro VC</option>
                      <option value="Seed Fund">Seed Fund</option>
                      <option value="Family Office">Family Office</option>
                      <option value="Accelerator">Accelerator</option>
                      <option value="Corporate VC">Corporate VC</option>
                      <option value="Syndicate">Syndicate</option>
                      <option value="Growth Equity">Growth Equity</option>
                    </select>
                    <select
                      data-testid={`select-geo-focus-${selectedSession.id}`}
                      value={geoFocusFilter}
                      onChange={(e) => changeGeoFocusFilter(e.target.value)}
                      title="Filter by whether the investor accepts founders from outside their own region"
                      className="px-2 py-2 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--foreground)/0.85)] text-xs rounded-lg focus:outline-none focus:ring-1 focus:ring-green-500/40"
                    >
                      <option value="">Any Geo</option>
                      <option value="global">🌍 Accepts Global Founders</option>
                      <option value="regional">📍 Region-Only</option>
                      <option value="unknown">Geo Unknown</option>
                    </select>
                                        <button type="button" data-testid={`btn-email-filter-${selectedSession.id}`} onClick={toggleHasEmailFilter} title="Emails only" className={`inline-flex items-center gap-1.5 px-2.5 py-2 text-xs rounded-lg border transition ${hasEmailOnly ? "bg-blue-500/20 text-blue-300 border-blue-500/40" : "bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] border-[hsl(var(--border))]"}`}>
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
                      <span className="hidden lg:inline">Emails</span>
                    </button>
                    <button type="button" data-testid={`btn-contact-filter-${selectedSession.id}`} onClick={toggleContactFilter} title="People only" className={`inline-flex items-center gap-1.5 px-2.5 py-2 text-xs rounded-lg border transition ${contactOnly ? "bg-teal-500/20 text-teal-300 border-teal-500/40" : "bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] border-[hsl(var(--border))]"}`}>
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/></svg>
                      <span className="hidden lg:inline">People</span>
                    </button>
                    <button type="button" data-testid={`btn-pitch-filter-${selectedSession.id}`} onClick={togglePitchFormFilter} title="Pitch form only" className={`inline-flex items-center gap-1.5 px-2.5 py-2 text-xs rounded-lg border transition ${pitchFormOnly ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/40" : "bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] border-[hsl(var(--border))]"}`}>
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                      <span className="hidden lg:inline">Pitch</span>
                    </button>
                    <button type="button" data-testid={`btn-verify-emails-${selectedSession.id}`} disabled={verifyingEmails} onClick={() => verifySessionEmails(selectedSession.id)} title="Check emails" className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-300 text-xs rounded-lg border border-emerald-500/25 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 ${verifyingEmails ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                      <span className="hidden lg:inline">{verifyingEmails ? "Checking..." : "Verify"}</span>
                    </button>
                    <button type="button" data-testid={`btn-enrich-contacts-${selectedSession.id}`} disabled={enrichingContacts} onClick={() => enrichContacts(selectedSession.id)} title="Enrich contacts" className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-violet-600/15 hover:bg-violet-600/25 text-violet-300 text-xs rounded-lg border border-violet-500/25 transition disabled:opacity-50">
                      <svg className={`w-3.5 h-3.5 ${enrichingContacts ? 'animate-pulse' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
                      <span className="hidden lg:inline">{enrichingContacts ? "Enriching..." : "Enrich"}</span>
                    </button>
                    <button data-testid={`btn-csv-email-${selectedSession.id}`} onClick={() => downloadCSV(selectedSession.id, true)} title="Export emails CSV" className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--foreground)/0.85)] text-xs rounded-lg border border-[hsl(var(--border))] transition">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                      <span className="hidden lg:inline">Emails CSV</span>
                    </button>
                    <button data-testid={`btn-csv-${selectedSession.id}`} onClick={() => downloadCSV(selectedSession.id, false)} title="Export all CSV" className="inline-flex items-center gap-1.5 px-2.5 py-2 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--foreground)/0.85)] text-xs rounded-lg border border-[hsl(var(--border))] transition">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                      <span className="hidden lg:inline">All CSV</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Email check summary */}
            {verifySummary && !isSearchMode && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2 text-xs text-emerald-200">
                <span>
                  Checked <strong>{verifySummary.checked}</strong> emails without AI:{" "}
                  <strong>{verifySummary.valid}</strong> valid
                  {verifySummary.smtpVerified > 0 ? ` (${verifySummary.smtpVerified} SMTP verified` : ""}
                  {verifySummary.catchAll > 0 ? `${verifySummary.smtpVerified > 0 ? ", " : " ("}${verifySummary.catchAll} catch-all` : ""}
                  {(verifySummary.smtpVerified > 0 || verifySummary.catchAll > 0) ? ")" : ""},{" "}
                  <strong>{verifySummary.invalid}</strong> invalid.
                </span>
                <button type="button" onClick={() => setVerifySummary(null)} className="text-emerald-300 hover:text-[hsl(var(--foreground))]">
                  Dismiss
                </button>
              </div>
            )}

            {/* People-first enrichment summary */}
            {enrichSummary && !isSearchMode && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-teal-500/10 border border-teal-500/30 rounded-lg px-3 py-2 text-xs text-teal-200">
                <span>
                  Scanned <strong>{enrichSummary.processed}</strong> websites:{" "}
                  <strong>{enrichSummary.people}</strong> people named,{" "}
                  <strong>{enrichSummary.directPhones}</strong> direct phones,{" "}
                  <strong>{enrichSummary.founded}</strong> founding years,{" "}
                  <strong>{enrichSummary.emails}</strong> personal emails.
                </span>
                <button type="button" onClick={() => setEnrichSummary(null)} className="text-teal-300 hover:text-[hsl(var(--foreground))]">
                  Dismiss
                </button>
              </div>
            )}

            {/* Session meta */}
            {selectedSession && !isSearchMode && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                <span className={`px-2 py-0.5 rounded font-medium ${
                  selectedSession.status === "running"   ? "bg-yellow-500/20 text-yellow-400" :
                  selectedSession.status === "paused"    ? "bg-blue-500/20 text-blue-400"     :
                  selectedSession.status === "completed" ? "bg-green-500/20 text-green-400"   :
                  "bg-red-500/20 text-red-400"
                }`}>
                  {selectedSession.status}
                </span>
                <span className="text-[hsl(var(--muted-foreground))] font-medium">{(selectedSession.niches ?? []).join(", ")}</span>
                <span className="text-gray-700">·</span>
                <span>{(selectedSession.countries ?? []).join(", ")}</span>
                <span className="text-gray-700">·</span>
                <span className="tabular-nums">{fmt(selectedSession.leadsCount)} leads · {fmt(selectedSession.emailCount)} emails</span>
              </div>
            )}

            {isSearchMode && <p className="text-xs text-blue-400">Searching across all sessions…</p>}

            {/* Empty state */}
            {selectedId === null && !isSearchMode && (
              <div className="flex flex-col items-center justify-center h-64 text-center">
                <svg className="w-10 h-10 text-gray-800 mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
                </svg>
                <p className="text-[hsl(var(--muted-foreground))] text-sm font-medium">Select a session to view leads</p>
                <p className="text-gray-700 text-xs mt-1">Or search above to find any lead</p>
              </div>
            )}

            {/* Lead table */}
            {(selectedId !== null || isSearchMode) && (
              <div className="overflow-x-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                {(leadsLoading && !isSearchMode) || (searchLoading && isSearchMode) ? (
                  <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground))] text-sm gap-2">
                    <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                    </svg>
                    {isSearchMode ? "Searching…" : "Loading leads…"}
                  </div>
                ) : displayLeads.length === 0 ? (
                  <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground))] text-sm">
                    {isSearchMode
                      ? `No results for "${debouncedQ}"`
                      : (pitchFormOnly || hasEmailOnly || contactOnly || investorTypeFilter || geoFocusFilter)
                        ? "No leads match the current filters"
                        : "No leads yet — scraping is starting…"}
                  </div>
                ) : (selectedSession?.sourceType && selectedSession.sourceType !== "google_maps") || displayLeads.some((l) => l.sourceType && l.sourceType !== "google_maps") ? (
                  <>
                  <div className="md:hidden divide-y divide-[hsl(var(--border))]">
                    {displayLeads.map((lead) => (
                      <div key={lead.id} className="p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-sm text-[hsl(var(--foreground))] truncate">{lead.name}</span>
                              {lead.sourceType && SOURCE_BADGES[lead.sourceType] && <span className={`px-1.5 py-0.5 rounded text-[9px] border ${SOURCE_BADGES[lead.sourceType].cls}`}>{SOURCE_BADGES[lead.sourceType].label}</span>}
                            </div>
                            <div className="text-xs text-[hsl(var(--muted-foreground))] truncate">{lead.firmName || lead.address || ""}{lead.roleTitle ? " · " + lead.roleTitle : ""}</div>
                          </div>
                          {lead.investorType && <span className="px-1.5 py-0.5 bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 rounded text-[9px] shrink-0">{lead.investorType}</span>}
                        </div>
                        <div className="flex flex-wrap gap-1.5 text-[10px]">
                          {lead.stages && <span className="px-1.5 py-0.5 bg-purple-500/10 text-purple-300 rounded">{lead.stages}</span>}
                          {lead.checkSize && <span className="px-1.5 py-0.5 bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] rounded">{lead.checkSize}</span>}
                          {lead.geoFocus === "global" && <span className="px-1.5 py-0.5 bg-emerald-500/10 text-emerald-300 rounded">Global</span>}
                        </div>
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="min-w-0">
                            {lead.email ? <a href={"mailto:"+lead.email} className="text-blue-400 text-xs truncate block max-w-[220px]">{lead.email}</a> : <span className="text-xs text-[hsl(var(--muted-foreground))]">No email</span>}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {lead.pitchFormUrl && <a href={lead.pitchFormUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] px-2 py-1 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">Pitch</a>}
                            {lead.website && <a href={lead.website} target="_blank" rel="noopener noreferrer" className="text-[10px] px-2 py-1 rounded bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] border border-[hsl(var(--border))]">Web</a>}
                            {lead.linkedinUrl && <a href={lead.linkedinUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] px-2 py-1 rounded bg-sky-500/10 text-sky-300 border border-sky-500/20">in</a>}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden md:block overflow-x-auto">
                  <table className="w-full min-w-[980px] text-xs">
                    <thead>
                      <tr className="border-b border-[hsl(var(--border))]/80 text-left">
                        {[
                          ["Lead", ""],
                          ["Firm", "hidden sm:table-cell"],
                          ["Email", ""],
                          ["Pitch", ""],
                          ["Focus", "hidden md:table-cell"],
                          ["Size", "hidden lg:table-cell"],
                          ["Links", "hidden lg:table-cell"],
                          ["Web", "hidden xl:table-cell"],
                          ["Location", "hidden xl:table-cell"],
                        ].map(([h, cls]) => (
                          <th key={h} className={`px-3 py-2.5 font-semibold text-[hsl(var(--muted-foreground))] whitespace-nowrap ${cls}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {displayLeads.map((lead) => (
                        <tr key={lead.id} data-testid={`lead-${lead.id}`}
                          className="border-b border-[hsl(var(--border))]/40 hover:bg-[hsl(var(--muted))]/30 transition-colors">
                          <td className="px-3 py-2 max-w-[180px]">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-[hsl(var(--foreground))] truncate">{lead.name}</span>
                              {lead.sourceType && SOURCE_BADGES[lead.sourceType] && (
                                <span className={`px-1 py-0.2 rounded text-[9px] border shrink-0 ${SOURCE_BADGES[lead.sourceType].cls}`}>
                                  {SOURCE_BADGES[lead.sourceType].label}
                                </span>
                              )}
                            </div>
                            {lead.bio && <span className="text-[hsl(var(--muted-foreground))] truncate block mt-0.5" title={lead.bio}>{lead.bio}</span>}
                          </td>
                          <td className="px-3 py-2 max-w-[160px] hidden sm:table-cell">
                            <span className="text-gray-200 font-medium truncate block">{lead.firmName || lead.address || "—"}</span>
                            <div className="flex items-center gap-1 mt-0.5 min-w-0">
                              {lead.investorType && (
                                <span className="px-1 py-0.2 bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 rounded text-[9px] shrink-0">
                                  {lead.investorType}
                                </span>
                              )}
                              {lead.geoFocus === "global" && (
                                <span
                                  className="px-1 py-0.2 bg-green-500/15 text-green-300 border border-green-500/30 rounded text-[9px] shrink-0"
                                  title="Accepts founders from anywhere (detected from their site copy)"
                                >Global</span>
                              )}
                              {lead.geoFocus === "regional" && (
                                <span
                                  className="px-1 py-0.2 bg-orange-500/15 text-orange-300 border border-orange-500/30 rounded text-[9px] shrink-0"
                                  title="Only funds founders from its own country / region"
                                >
                                  📍 Region-only
                                </span>
                              )}
                              {lead.roleTitle && <span className="text-[hsl(var(--muted-foreground))] truncate">{lead.roleTitle}</span>}
                            </div>
                          </td>
                          <td className="px-3 py-2 max-w-[230px]">
                            {lead.email ? (
                              <div className="flex items-center gap-1 min-w-0">
                                {lead.emailVerified === 1 && (
                                  <svg className="w-3 h-3 text-green-400 shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-label="Verified email">
                                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd"/>
                                  </svg>
                                )}
                                <a href={"mailto:" + lead.email} className="text-blue-400 hover:text-blue-300 truncate block">{lead.email}</a>
                                {lead.emailStatus && EMAIL_STATUS_BADGES[lead.emailStatus] && (
                                  <span
                                    className={`px-1 py-0.2 rounded text-[9px] border shrink-0 ${EMAIL_STATUS_BADGES[lead.emailStatus].cls}`}
                                    title={EMAIL_STATUS_BADGES[lead.emailStatus].title}
                                  >
                                    {EMAIL_STATUS_BADGES[lead.emailStatus].label}
                                  </span>
                                )}
                                {lead.emailSource === "pattern_inferred" && (
                                  <span className="px-1 py-0.2 bg-amber-500/15 text-amber-300 border border-amber-500/30 rounded text-[9px] shrink-0" title="Pattern derived + DNS/SMTP verified">inferred</span>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-700 italic">no email</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {lead.pitchFormUrl ? (
                              <a
                                href={lead.pitchFormUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-1.5 py-0.5 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 rounded text-[10px] inline-flex items-center gap-1"
                              >
                                Pitch Us ↗
                              </a>
                            ) : lead.hasPitchForm === 1 ? (
                              <span className="px-1.5 py-0.5 bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 rounded text-[10px]">
                                Form Found
                              </span>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 max-w-[160px] hidden md:table-cell">
                            {lead.stages && <span className="px-1.5 py-0.5 bg-purple-500/15 text-purple-300 rounded text-[10px] inline-block mr-1">{lead.stages}</span>}
                            <span className="text-[hsl(var(--muted-foreground))] truncate block">{lead.sectors || lead.niche}</span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--foreground)/0.85)] hidden lg:table-cell">
                            {lead.checkSize || lead.fundSize || <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden lg:table-cell">
                            <div className="flex items-center gap-2">
                              {lead.linkedinUrl && (
                                <a href={lead.linkedinUrl} target="_blank" rel="noopener noreferrer" title="LinkedIn"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-sky-500/10 text-sky-400 hover:bg-sky-500/20 ring-1 ring-sky-500/20 transition">
                                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current" aria-hidden="true"><path d="M20.45 20.45h-3.55v-5.57c0-1.33-.02-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.36V9h3.41v1.56h.05c.47-.9 1.64-1.85 3.37-1.85 3.61 0 4.27 2.37 4.27 5.45v6.29ZM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12ZM3.56 20.45h3.56V9H3.56v11.45Z"/></svg>
                                </a>
                              )}
                              {lead.twitterUrl && (
                                <a href={lead.twitterUrl} target="_blank" rel="noopener noreferrer" title="X"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-white/5 text-[hsl(var(--foreground))] hover:bg-white/10 ring-1 ring-white/10 transition">
                                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>
                                </a>
                              )}
                              {lead.crunchbaseUrl && (
                                <a href={lead.crunchbaseUrl} target="_blank" rel="noopener noreferrer" title="Crunchbase"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-amber-500/10 text-amber-400 hover:bg-amber-500/20 ring-1 ring-amber-500/20 transition text-[10px] font-bold">CB</a>
                              )}
                              {lead.angellistUrl && (
                                <a href={lead.angellistUrl} target="_blank" rel="noopener noreferrer" title="AngelList"
                                  className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-purple-500/10 text-purple-400 hover:bg-purple-500/20 ring-1 ring-purple-500/20 transition text-[10px] font-bold">AL</a>
                              )}
                              {!lead.linkedinUrl && !lead.twitterUrl && !lead.crunchbaseUrl && !lead.angellistUrl && (
                                <span className="text-[hsl(var(--muted-foreground))]">—</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden xl:table-cell">
                            {lead.website ? (
                              <a href={lead.website} target="_blank" rel="noopener noreferrer"
                                className="text-blue-400 hover:text-blue-300 truncate block max-w-[120px]">
                                {lead.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                              </a>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                            {lead.phone && <span className="text-[10px] text-[hsl(var(--muted-foreground))] block">{lead.phone}</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] hidden xl:table-cell">
                            {lead.city}{lead.country && lead.country !== "Global" ? `, ${lead.country}` : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                  </>
                ) : (
                  <table className="w-full min-w-[980px] text-xs">
                    <thead>
                      <tr className="border-b border-[hsl(var(--border))]/80 text-left">
                        {[
                          ["Business / Person",""],["Niche","hidden sm:table-cell"],["Email",""],
                          ["Phone / Direct","hidden md:table-cell"],["Age","hidden lg:table-cell"],
                          ["City","hidden lg:table-cell"],
                          ["Country","hidden xl:table-cell"],["Rating","hidden lg:table-cell"],
                          ["Reviews","hidden lg:table-cell"],["Website","hidden xl:table-cell"],
                          ["Maps","hidden xl:table-cell"],
                        ].map(([h, cls]) => (
                          <th key={h} className={`px-3 py-2.5 font-semibold text-[hsl(var(--muted-foreground))] whitespace-nowrap ${cls}`}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {displayLeads.map((lead) => (
                        <tr key={lead.id} data-testid={`lead-${lead.id}`}
                          className="border-b border-[hsl(var(--border))]/40 hover:bg-[hsl(var(--muted))]/30 transition-colors">
                          <td className="px-3 py-2 max-w-[190px]">
                            <span className="font-medium text-[hsl(var(--foreground))] truncate block">{lead.name}</span>
                            {lead.contactName ? (
                              <span className="text-teal-300 truncate block mt-0.5" title={`${lead.contactName}${lead.contactRole ? ` — ${lead.contactRole}` : ""}`}>
                                {lead.contactName}{lead.contactRole ? ` · ${lead.contactRole}` : ""}
                              </span>
                            ) : (
                              <span className="text-gray-700 italic block mt-0.5">no named contact</span>
                            )}
                            {lead.address && <span className="text-[hsl(var(--muted-foreground))] truncate block mt-0.5">{lead.address}</span>}
                          </td>
                          <td className="px-3 py-2 hidden sm:table-cell">
                            <span className="px-1.5 py-0.5 bg-gray-700/60 text-[hsl(var(--foreground)/0.85)] rounded text-xs">{lead.niche}</span>
                          </td>
                          <td className="px-3 py-2 max-w-[190px]">
                            {lead.email ? (
                              <div className="flex items-center gap-1 min-w-0">
                                {lead.emailVerified === 1 && (
                                  <svg className="w-3 h-3 text-green-400 shrink-0" fill="currentColor" viewBox="0 0 20 20" aria-label="MX verified">
                                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd"/>
                                  </svg>
                                )}
                                <a href={"mailto:" + lead.email} className="text-blue-400 hover:text-blue-300 truncate block">{lead.email}</a>
                                {lead.emailType === "personal" && (
                                  <span className="px-1 py-0.2 bg-teal-500/15 text-teal-300 border border-teal-500/30 rounded text-[9px] shrink-0" title="Named mailbox matching a real person">
                                    personal
                                  </span>
                                )}
                                {lead.emailType === "role" && (
                                  <span className="px-1 py-0.2 bg-amber-500/15 text-amber-300 border border-amber-500/30 rounded text-[9px] shrink-0" title="Role mailbox such as owner@ or director@">
                                    role
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-gray-700 italic">no email</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden md:table-cell">
                            {lead.contactPhone ? (
                              <a
                                href={"tel:" + lead.contactPhone.replace(/[^\d+]/g, "")}
                                className="text-fuchsia-300 hover:text-fuchsia-200 block"
                                title="Direct / personal phone from the business website"
                              >
                                {lead.contactPhone}
                              </a>
                            ) : lead.phone ? (
                              <span className="text-[hsl(var(--muted-foreground))] block">{lead.phone}</span>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                            {lead.contactPhone && lead.phone && lead.phone !== lead.contactPhone && (
                              <span className="text-[10px] text-[hsl(var(--muted-foreground))] block">{lead.phone}</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden lg:table-cell">
                            {lead.businessStarted || lead.yearsInBusiness != null ? (
                              <>
                                {lead.yearsInBusiness != null && <span className="text-amber-300 block">{lead.yearsInBusiness} yrs</span>}
                                {lead.businessStarted && <span className="text-[10px] text-[hsl(var(--muted-foreground))] block">since {lead.businessStarted}</span>}
                              </>
                            ) : (
                              <span className="text-gray-700">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] hidden lg:table-cell">{lead.city}</td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] hidden xl:table-cell">{lead.country}</td>
                          <td className="px-3 py-2 whitespace-nowrap hidden lg:table-cell">
                            {lead.rating ? <span className="text-yellow-400">★ {lead.rating}</span> : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] tabular-nums hidden lg:table-cell">
                            {lead.reviewsCount != null ? lead.reviewsCount : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden xl:table-cell">
                            {lead.website
                              ? <a href={lead.website} target="_blank" rel="noopener noreferrer"
                                  className="text-blue-400 hover:text-blue-300 truncate block max-w-[110px]">
                                  {lead.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                                </a>
                              : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden xl:table-cell">
                            {lead.mapsUrl
                              ? <a href={lead.mapsUrl} target="_blank" rel="noopener noreferrer"
                                  className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground)/0.85)] underline">View</a>
                              : <span className="text-gray-700">—</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* Pagination */}
            {selectedId !== null && !isSearchMode && leadsTotal > LEADS_PER_PAGE && (
              <div className="flex items-center justify-between text-xs text-[hsl(var(--muted-foreground))] pt-1">
                <span className="tabular-nums">
                  {(leadsPage - 1) * LEADS_PER_PAGE + 1}–{Math.min(leadsPage * LEADS_PER_PAGE, leadsTotal)} of {fmt(leadsTotal)}
                </span>
                <div className="flex items-center gap-1.5">
                  <button disabled={leadsPage <= 1}
                    onClick={() => { const p = leadsPage - 1; setLeadsPage(p); fetchLeads(selectedId!, p); }}
                    className="px-2.5 py-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded text-xs hover:bg-[hsl(var(--muted)/0.8)] disabled:opacity-30 transition">← Prev</button>
                  <span className="text-[hsl(var(--muted-foreground))] px-1 tabular-nums">p.{leadsPage}</span>
                  <button disabled={leadsPage * LEADS_PER_PAGE >= leadsTotal}
                    onClick={() => { const p = leadsPage + 1; setLeadsPage(p); fetchLeads(selectedId!, p); }}
                    className="px-2.5 py-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded text-xs hover:bg-[hsl(var(--muted)/0.8)] disabled:opacity-30 transition">Next →</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
