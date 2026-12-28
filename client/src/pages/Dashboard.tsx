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
  startTime?: number;
  platforms?: string[];
  config?: Record<string, unknown>;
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

const PLATFORM_LABELS: Record<string, string> = {
  web: "Web",
  linkedin: "LinkedIn",
  twitter: "X",
  google_maps: "Maps",
};

const PLATFORM_CLS: Record<string, string> = {
  web: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  linkedin: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  twitter: "bg-zinc-500/20 text-zinc-200 border-zinc-500/30",
  google_maps: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
};

function PlatformLogo({ id, className = "w-3 h-3" }: { id: string; className?: string }) {
  if (id === "linkedin") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.34V9h3.42v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.07 2.07 0 1 1 0-4.13 2.07 2.07 0 0 1 0 4.13zM7.12 20.45H3.55V9h3.57v11.45z" />
      </svg>
    );
  }
  if (id === "twitter") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.67l7.73-8.84L1.25 2.25h6.83l4.71 6.23 5.45-6.23zm-1.16 17.52h1.83L7.08 4.13H5.12l11.96 15.64z" />
      </svg>
    );
  }
  if (id === "google_maps") {
    return (
      <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#34a853" d="M12 22s7-6.1 7-12a7 7 0 1 0-14 0c0 5.9 7 12 7 12z" />
        <path fill="#4285f4" d="M12 22s7-6.1 7-12a7 7 0 0 0-7-7v19z" />
        <circle cx="12" cy="10" r="3.1" fill="#fff" />
        <circle cx="12" cy="10" r="1.45" fill="#ea4335" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.7 2.6 4 5.6 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.6-4-9s1.3-6.4 4-9z" />
    </svg>
  );
}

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
  if (!lpm || lpm <= 0 || remaining <= 0) return "-";
  const mins = Math.ceil(remaining / lpm);
  if (mins < 60) return mins + " min";
  return Math.floor(mins / 60) + "h " + (mins % 60) + "m";
}

// -- Animated number hook --
function useAnimNum(target: number, ms = 220): number {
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

// -- SVG Speedometer: yellow car-dial with numbered scale, fast live needle
//    motion and a faster response while hovered. --
function Speedometer({ lpm, maxLpm }: { lpm: number; maxLpm: number }) {
  const [hover, setHover] = useState(false);
  const safeMax = Math.max(10, maxLpm);
  const targetFrac = Math.min(1, Math.max(0, lpm / safeMax));

  // Car-like motion: ease the needle/arc toward every new value instead of
  // jumping. 300ms normal, 150ms while hovered for the fast response.
  const [frac, setFrac] = useState(targetFrac);
  const fracRef = useRef(targetFrac);
  useEffect(() => {
    const from = fracRef.current;
    const to = targetFrac;
    // Sub-second, per-frame easing: every arrival visibly sweeps the needle,
    // even when the rate is only 1 lead/minute.
    const duration = hover ? 90 : 180;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = from + (to - from) * eased;
      fracRef.current = next;
      setFrac(next);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [targetFrac, hover]);

  const cx = 100, cy = 104, R = 78, needleLen = 63;
  const toXY = (svgDeg: number, r = R) => {
    const rad = (svgDeg * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)] as [number, number];
  };

  const [bx1, by1] = toXY(180);
  const [bx2, by2] = toXY(360);
  const currentDeg = 180 + frac * 180;
  const [ax2, ay2] = toXY(currentDeg);
  // The dial sweep is at most 180°, so the SVG large-arc flag must stay 0.
  // (Setting it to 1 past halfway drew the complementary arc, which made the
  // yellow fill jump/shift upward instead of following the needle.)
  const arcLargeFlag = 0;
  const needleAngle = frac * 180;
  const shown = frac * safeMax;
  const shownLabel = shown >= 100 ? Math.round(shown).toString() : shown.toFixed(1);

  // Always put readable numbers around the arc. 10/20/... stay low on the
  // dial at first; the needle then visibly sweeps as the rate climbs.
  const tickCount = 6;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => {
    const f = i / tickCount;
    const d = 180 + f * 180;
    const [x1, y1] = toXY(d, R - 8);
    const [x2, y2] = toXY(d, R + 3);
    const [lx, ly] = toXY(d, R + 15);
    return { f, x1, y1, x2, y2, lx, ly, label: Math.round(f * safeMax), active: f <= frac + 0.001 };
  });

  return (
    <div
      className={`relative flex items-center justify-center w-[224px] h-[144px] sm:w-[248px] sm:h-[158px] transition-transform duration-200 ${hover ? "scale-[1.025]" : ""}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title="Live leads per minute — hover for a faster needle"
    >
      {hover && (
        <div className="absolute top-0 right-0 px-2 py-0.5 rounded-full bg-amber-400/15 border border-amber-400/40 text-[9px] font-semibold text-amber-300 tracking-wide z-10">
          FAST LIVE
        </div>
      )}
      <svg
        viewBox="0 0 200 148"
        className={`w-full h-full overflow-visible transition-[filter] duration-200 ${hover ? "drop-shadow-[0_0_16px_rgba(250,204,21,0.28)]" : ""}`}
        aria-label={`${lpm.toFixed(1)} leads per minute`}
      >
        <defs>
          <radialGradient id="needleGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#facc15" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#facc15" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="yellowArc" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#f59e0b" />
            <stop offset="55%" stopColor="#facc15" />
            <stop offset="100%" stopColor="#fde047" />
          </linearGradient>
        </defs>

        {/* Dark track */}
        <path
          d={`M ${bx1.toFixed(1)} ${by1.toFixed(1)} A ${R} ${R} 0 0 1 ${bx2.toFixed(1)} ${by2.toFixed(1)}`}
          fill="none" stroke="#27272a" strokeWidth="11" strokeLinecap="round"
        />

        {/* Yellow live arc */}
        {frac > 0.005 && (
          <path
            d={`M ${bx1.toFixed(1)} ${by1.toFixed(1)} A ${R} ${R} 0 ${arcLargeFlag} 1 ${ax2.toFixed(1)} ${ay2.toFixed(1)}`}
            fill="none" stroke="url(#yellowArc)" strokeWidth="11" strokeLinecap="round"
            style={{ filter: "drop-shadow(0 0 5px rgba(250,204,21,0.55))" }}
          />
        )}

        {/* Numbered car-dial ticks */}
        {ticks.map(({ x1, y1, x2, y2, active }, i) => (
          <line
            key={i} x1={x1.toFixed(1)} y1={y1.toFixed(1)} x2={x2.toFixed(1)} y2={y2.toFixed(1)}
            stroke={active ? "#fbbf24" : "#52525b"}
            strokeWidth={i % 2 === 0 ? 2 : 1.25}
            strokeLinecap="round"
          />
        ))}
        {ticks.map(({ lx, ly, label, active }, i) => (
          <text
            key={`label-${i}`} x={lx.toFixed(1)} y={(ly + 3).toFixed(1)}
            fill={active ? "#fde68a" : "#71717a"} fontSize="6.5" fontWeight={active ? 700 : 500}
            textAnchor="middle" className="tabular-nums"
          >
            {label}
          </text>
        ))}

        {/* Needle + yellow glow.
            Use the SVG transform attribute (not CSS transform-origin): it has
            identical geometry in Chrome, Edge, Firefox and Safari and cannot
            drift off the pivot as the rate changes. */}
        <g transform={`rotate(${needleAngle.toFixed(2)} ${cx} ${cy})`}>
          <circle cx={cx} cy={cy} r="31" fill="url(#needleGlow)" opacity={frac > 0.02 ? 1 : 0} />
          <line
            x1={cx} y1={cy}
            x2={cx - needleLen} y2={cy}
            stroke={frac > 0.02 ? "#fef08a" : "#71717a"} strokeWidth="2.8" strokeLinecap="round"
            style={frac > 0.02 ? { filter: "drop-shadow(0 0 4px rgba(250,204,21,0.7))" } : undefined}
          />
          <circle cx={cx - needleLen} cy={cy} r="2.6" fill={frac > 0.02 ? "#facc15" : "#52525b"} />
        </g>

        {/* Hub */}
        <circle cx={cx} cy={cy} r="7" fill="#111827" stroke="#52525b" strokeWidth="1.5" />
        <circle cx={cx} cy={cy} r="3.2" fill={frac > 0.01 ? "#facc15" : "#52525b"} />

        {/* Digital readout + live label */}
        <text x={cx} y={cy + 27} fill="#fde047" fontSize="16" fontWeight="800" textAnchor="middle" className="tabular-nums">
          {shownLabel}
        </text>
        <text x={cx} y={cy + 37} fill="#a1a1aa" fontSize="6.5" textAnchor="middle" letterSpacing="0.6">
          LEADS / MIN • LIVE
        </text>
      </svg>
    </div>
  );
}

export default function Dashboard({ user, onLogout, onNewScrape }: Props) {
  const [sessions, setSessions]           = useState<Session[]>([]);
  const [loading, setLoading]             = useState(true);
  const [sessionsPanelOpen, setSessionsPanelOpen] = useState(true);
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
  // Latest values for the long-lived WebSocket handler (stable connection).
  const selectedIdRef = useRef<number | null>(null);
  const leadsPageRef = useRef(1);
  const sessionsRef = useRef<Session[]>([]);
  const gaugeIdRef = useRef<number | null>(null);
  const fetchSessionsRef = useRef<() => Promise<void>>(async () => {});
  const fetchStatsRef = useRef<(sid?: number | null) => Promise<void>>(async () => {});
  const fetchLeadsRef = useRef<(sid: number, page: number) => Promise<void>>(async () => {});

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

  const fetchStats = useCallback(async (sessionId?: number | null) => {
    const qs = sessionId ? `?sessionId=${sessionId}` : "";
    const r = await fetch(`/api/stats${qs}`, { headers: { "x-user-id": String(user.id) } });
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

  // Keep latest refs for the stable WS handler.
  sessionsRef.current = sessions;
  selectedIdRef.current = selectedId;
  leadsPageRef.current = leadsPage;
  fetchSessionsRef.current = fetchSessions;
  fetchStatsRef.current = fetchStats;
  fetchLeadsRef.current = (sid: number, page: number) => fetchLeads(sid, page);

  useEffect(() => { fetchSessions(); fetchStats(selectedIdRef.current); }, [fetchSessions, fetchStats]);

  // Auto-select latest session on initial load so leads appear right away
  useEffect(() => {
    if (!autoSelectedRef.current && selectedId === null && sessions.length > 0) {
      autoSelectedRef.current = true;
      setSelectedId(sessions[0].id);
      fetchLeads(sessions[0].id, 1);
      fetchStats(sessions[0].id);
    }
  }, [sessions, selectedId, fetchLeads, fetchStats]);

  // Pure live updates: no polling. Sessions, lead counts, status changes and
  // reconnects arrive over the WebSocket; HTTP is only used for the initial
  // page load, user actions, and the selected lead-table page.

  // WebSocket - stable connection with auto-reconnect and live updates.
  // Depends only on user.id so selecting a session or paging never drops it.
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        try { ws?.send(JSON.stringify({ type: "subscribe", sessionId: selectedIdRef.current ?? 0 })); } catch {}
        // One resync on connect/reconnect; not a polling loop.
        void fetchSessionsRef.current();
        void fetchStatsRef.current(gaugeIdRef.current);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type !== "session_update") return;
          const sid = Number(msg.sessionId);
          const nextStatus = msg.status as Session["status"] | undefined;
          const terminal = nextStatus === "completed" || nextStatus === "failed";
          const known = sessionsRef.current.some((s) => s.id === sid);

          setSessions((prev) => {
            if (!prev.some((s) => s.id === sid)) return prev;
            return prev.map((s) =>
              s.id === sid
                ? {
                    ...s,
                    leadsCount: typeof msg.leadsCount === "number" ? msg.leadsCount : s.leadsCount,
                    emailCount: typeof msg.emailCount === "number" ? msg.emailCount : s.emailCount,
                    status: nextStatus ?? s.status,
                    leadsPerMinute: typeof msg.leadsPerMinute === "number" ? msg.leadsPerMinute : s.leadsPerMinute,
                    startTime: typeof msg.startTime === "number" ? msg.startTime : s.startTime,
                    ...(terminal ? { completedAt: new Date().toISOString() } : {}),
                  }
                : s,
            );
          });

          // A brand new session (launched in another tab / restart) — reload list.
          if (!known) void fetchSessionsRef.current();

          if (sid === selectedIdRef.current) {
            void fetchLeadsRef.current(sid, leadsPageRef.current);
            if (sid !== gaugeIdRef.current) void fetchStatsRef.current(sid);
          }

          // Debounced stats/session refresh; terminal transitions also refresh
          // the session list so the final status/count is authoritative.
          if (refreshTimer) clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => {
            if (terminal || !known) void fetchSessionsRef.current();
            void fetchStatsRef.current(gaugeIdRef.current);
          }, terminal ? 150 : 350);
        } catch {}
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (!closed) retry = setTimeout(connect, 1500);
      };
      ws.onerror = () => {
        try { ws?.close(); } catch {}
      };
    };

    connect();
    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (refreshTimer) clearTimeout(refreshTimer);
      try { ws?.close(); } catch {}
      wsRef.current = null;
    };
  }, [user.id]);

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
        await Promise.all([fetchLeads(sid, leadsPage, pitchFormOnly), fetchStats(gaugeIdRef.current)]);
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
          fetchStats(gaugeIdRef.current),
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

  // Gauge session: selected if active, otherwise first running/paused, otherwise
  // the selected session (even completed/failed) so stats stay consistent.
  const gaugeSession = (selectedSession?.status === "running" || selectedSession?.status === "paused")
    ? selectedSession
    : activeSessions[0] ?? pausedList[0] ?? selectedSession ?? sessions[0] ?? null;

  // Scope aggregate stats to the gauge session so KPIs, speedometer and the
  // leads table always describe the same session.
  useEffect(() => {
    gaugeIdRef.current = gaugeSession?.id ?? null;
    fetchStats(gaugeSession?.id ?? null);
  }, [gaugeSession?.id, fetchStats]);

  // Live arrival rate: leads that arrived during the last 60 seconds. A single
  // lead = 1 lead/min (not 6), so the dial moves for slow trickles too.
  const RATE_WINDOW_MS = 60_000;
  const rateRef = useRef<{ sid: number | null; events: number[]; lastLeads: number }>({
    sid: null,
    events: [],
    lastLeads: 0,
  });
  const [liveRate, setLiveRate] = useState(0);

  // Arrival timestamps come from WebSocket-driven leadsCount changes.
  useEffect(() => {
    if (!gaugeSession) { setLiveRate(0); return; }
    const now = Date.now();
    const store = rateRef.current;
    if (store.sid !== gaugeSession.id) {
      store.sid = gaugeSession.id;
      store.events = [];
      store.lastLeads = gaugeSession.leadsCount;
      setLiveRate(0);
      return;
    }
    const delta = Math.max(0, gaugeSession.leadsCount - store.lastLeads);
    if (delta > 0) {
      for (let i = 0; i < delta; i++) store.events.push(now);
      store.lastLeads = gaugeSession.leadsCount;
    }
    store.events = store.events.filter((t) => now - t <= RATE_WINDOW_MS);
    if (gaugeSession.status !== "running") { setLiveRate(0); return; }
    setLiveRate(store.events.length);
  }, [gaugeSession?.id, gaugeSession?.status, gaugeSession?.leadsCount]);

  // Millisecond-resolution expiry without polling: RAF removes events as they
  // age out of the 60s window. State changes only when the rate actually
  // changes; the needle itself eases every frame inside <Speedometer>.
  useEffect(() => {
    if (!gaugeSession || gaugeSession.status !== "running") return;
    let raf = 0;
    const tick = () => {
      const now = Date.now();
      const store = rateRef.current;
      if (store.sid === gaugeSession.id) {
        const before = store.events.length;
        store.events = store.events.filter((t) => now - t <= RATE_WINDOW_MS);
        if (store.events.length !== before) setLiveRate(store.events.length);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [gaugeSession?.id, gaugeSession?.status]);

  const lpm = gaugeSession?.status === "running" ? liveRate : 0;
  // Stable tiers keep the numbered dial readable while still leaving room for
  // bursts: 0–60 is the normal scale, then 120/180/… for fast run rates.
  const maxLpm = lpm <= 60 ? 60 : lpm <= 120 ? 120 : lpm <= 180 ? 180 : Math.ceil(lpm / 60) * 60;
  const progressPct = gaugeSession
    ? Math.min(100, Math.round((gaugeSession.leadsCount / Math.max(1, gaugeSession.targetVolume)) * 100))
    : 0;
  const remaining = gaugeSession ? Math.max(0, gaugeSession.targetVolume - gaugeSession.leadsCount) : 0;

  const kpis = stats ? [
    { label: "Leads", value: animLeads, sub: gaugeSession ? `${fmt(remaining)} remaining · ${progressPct}% of ${fmt(gaugeSession.targetVolume)}` : `${sessions.length} sessions · ${sessions.filter((s) => s.status === "completed").length} done`, color: "text-emerald-300", bg: "bg-emerald-500/10" },
    { label: "Reachable Emails", value: animEmails, sub: `${fmt(stats.verifiedEmails)} verified · ${pct(stats.verifiedEmails, stats.totalEmails)} verified rate`, color: "text-sky-300", bg: "bg-sky-500/10" },
    { label: "Decision Makers", value: stats.peopleNamed ?? 0, sub: `${pct(stats.peopleNamed ?? 0, stats.totalLeads)} named contacts`, color: "text-violet-300", bg: "bg-violet-500/10" },
    { label: "Active Now", value: activeSessions.length + pausedList.length, sub: activeSessions.length > 0 ? `${activeSessions.length} running now` : gaugeSession ? `Viewing session #${gaugeSession.id} (${gaugeSession.status})` : "No active scrapes", color: activeSessions.length > 0 ? "text-lime-300" : "text-[hsl(var(--muted-foreground))]", bg: activeSessions.length > 0 ? "bg-lime-500/10" : "bg-[hsl(var(--muted))]" },
  ] : [];

  const statusColor = (s: Session["status"]) =>
    s === "running" ? "text-yellow-400" : s === "paused" ? "text-blue-400" : s === "completed" ? "text-green-400" : "text-red-400";
  const statusDot = (s: Session["status"]) =>
    s === "running" ? "bg-yellow-400 animate-pulse" : s === "paused" ? "bg-blue-400" : s === "completed" ? "bg-green-400" : "bg-red-400";

  return (
    <div className="min-h-full bg-[hsl(var(--background))] text-[hsl(var(--foreground))]">

      <div className="max-w-7xl mx-auto w-full min-w-0 px-3 sm:px-4 py-4 sm:py-6 space-y-4">

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-[0.18em] text-[hsl(var(--muted-foreground))] font-semibold">Prospecting workspace</p>
            <h1 className="mt-1 text-2xl sm:text-3xl font-bold tracking-tight">Dashboard</h1>
            <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">Track runs, review leads, and export clean outreach lists.</p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {activeSessions.length > 0 && (
              <div className="flex items-center gap-1.5 bg-amber-500/10 border border-amber-500/20 rounded-full px-2.5 py-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                <span className="text-amber-300 text-xs font-medium">{activeSessions.length} running</span>
              </div>
            )}
            {serverIp && (
              <span data-testid="text-server-ip" className="hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-xs text-[hsl(var(--muted-foreground))] font-mono">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                {serverIp}
              </span>
            )}
            <button onClick={onNewScrape} data-testid="btn-new-scrape" className="inline-flex items-center gap-2 px-3 py-2 bg-[hsl(var(--primary))] hover:opacity-90 text-black text-sm font-semibold rounded-lg transition shadow-sm">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4"/></svg>
              <span>New Scrape</span>
            </button>
            <button onClick={() => exportAll(true)} disabled={exporting} data-testid="btn-export-emails" className="inline-flex items-center gap-2 px-3 py-2 bg-[hsl(var(--card))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground))] text-sm rounded-lg border border-[hsl(var(--border))] transition disabled:opacity-50">
              <svg className={`w-4 h-4 ${exporting ? "animate-spin" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
              <span className="hidden sm:inline">Export Emails</span>
            </button>
            <button onClick={() => exportAll(false)} disabled={exporting} data-testid="btn-export-all" className="inline-flex items-center gap-2 px-3 py-2 bg-[hsl(var(--card))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] text-sm rounded-lg border border-[hsl(var(--border))] transition disabled:opacity-50">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
              <span className="hidden sm:inline">Export All</span>
            </button>
          </div>
        </div>


        {/* KPI Cards */}
        {!loading && stats && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
            {kpis.map(({ label, value, sub, color, bg }) => (
              <div key={label} className={`${bg} rounded-xl border border-white/10 px-3.5 py-3 min-w-0 transition-colors hover:border-white/20`}>
                <p className="text-[11px] uppercase tracking-wide text-[hsl(var(--muted-foreground))] truncate">{label}</p>
                <p className={`mt-2 text-xl sm:text-2xl font-semibold ${color} leading-none tabular-nums`}>{fmt(typeof value === "number" ? value : 0)}</p>
                <p className="text-[11px] text-[hsl(var(--muted-foreground))]/85 mt-2 leading-snug line-clamp-2">{sub}</p>
              </div>
            ))}
          </div>
        )}

        {/* Live Speedometer Panel */}
        {gaugeSession && (
          <div className="bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl p-4">
            <div className="flex flex-col sm:flex-row sm:items-start gap-4">

              {/* Animated SVG speedometer */}
              <div className="flex items-center justify-center shrink-0 sm:w-[248px]">
                <Speedometer lpm={lpm} maxLpm={maxLpm} />
              </div>

              {/* Info + controls */}
              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`w-2 h-2 rounded-full ${statusDot(gaugeSession.status)}`} />
                  <span className={`text-xs font-bold ${statusColor(gaugeSession.status)}`}>
                    {gaugeSession.status === "running"
                      ? "SCRAPING"
                      : gaugeSession.status === "paused"
                        ? "PAUSED"
                        : gaugeSession.status === "completed"
                          ? "COMPLETED"
                          : "FAILED"}
                  </span>
                  <span className="text-xs text-[hsl(var(--foreground)/0.85)] font-medium truncate max-w-[220px] sm:max-w-none">
                    {(gaugeSession.niches ?? []).slice(0, 3).join(", ")}
                  </span>
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">·</span>
                  <span className="text-xs text-[hsl(var(--muted-foreground))] truncate">{(gaugeSession.countries ?? []).join(", ")}</span>
                </div>

                {/* Selected platforms + source */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {gaugeSession.sourceType && SOURCE_BADGES[gaugeSession.sourceType] && (
                    <span className={`px-1.5 py-0.5 rounded-md text-[10px] border font-medium ${SOURCE_BADGES[gaugeSession.sourceType].cls}`}>
                      {SOURCE_BADGES[gaugeSession.sourceType].label}
                    </span>
                  )}
                  {(gaugeSession.platforms ?? []).map((p) => (
                    <span key={p} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] border ${PLATFORM_CLS[p] ?? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))]"}`}>
                      <PlatformLogo id={p} className="w-3 h-3" />
                      {PLATFORM_LABELS[p] ?? p}
                    </span>
                  ))}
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
            Loading...
          </div>
        )}

        {/* Main Layout */}
        <div className="flex gap-3 items-start">

          {/* Session sidebar — sticky, full-height, expandable with internal scroll */}
          <aside
            data-testid="sessions-sidebar"
            className={`hidden md:flex flex-col shrink-0 sticky top-3 self-start max-h-[calc(100vh-1.5rem)] bg-[hsl(var(--card))] border border-[hsl(var(--border))] rounded-xl overflow-hidden transition-all duration-200 ${
              sessionsPanelOpen ? "w-64" : "w-12"
            }`}
          >
            <div className={`flex items-center gap-1.5 px-2.5 py-2 border-b border-[hsl(var(--border))] shrink-0 ${sessionsPanelOpen ? "justify-between" : "justify-center"}`}>
              {sessionsPanelOpen && (
                <div className="flex items-center gap-1.5 min-w-0">
                  <h2 className="text-xs font-semibold text-[hsl(var(--foreground)/0.85)] uppercase tracking-wider">Sessions</h2>
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] tabular-nums">
                    {sessions.length}
                  </span>
                </div>
              )}
              <button
                type="button"
                data-testid="sessions-toggle"
                onClick={() => setSessionsPanelOpen((v) => !v)}
                title={sessionsPanelOpen ? "Collapse sessions" : "Expand sessions"}
                aria-label={sessionsPanelOpen ? "Collapse sessions" : "Expand sessions"}
                className="p-1.5 rounded-md text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))] transition shrink-0"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  {sessionsPanelOpen
                    ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7M20 19l-7-7 7-7" />
                    : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M4 5l7 7-7 7" />}
                </svg>
              </button>
            </div>

            {sessionsPanelOpen ? (
              <div className="flex-1 overflow-y-auto p-2 space-y-1.5" data-testid="sessions-list">
                {sessions.length === 0 && !loading && (
                  <p className="text-xs text-[hsl(var(--muted-foreground))] px-1 py-2">No sessions yet — start a scrape!</p>
                )}
                {sessions.map((s) => {
                  const pctDone = Math.min(100, Math.round((s.leadsCount / Math.max(1, s.targetVolume)) * 100));
                  const statusLabel =
                    s.status === "running" ? "Running"
                      : s.status === "paused" ? "Paused"
                        : s.status === "completed" ? "Completed"
                          : "Failed";
                  return (
                    <div
                      key={s.id}
                      data-testid={`session-${s.id}`}
                      role="button"
                      tabIndex={0}
                      aria-pressed={selectedId === s.id}
                      onClick={() => selectSession(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectSession(s.id);
                        }
                      }}
                      className={`w-full text-left rounded-xl border px-2.5 py-2.5 cursor-pointer transition-all focus:outline-none focus:ring-1 focus:ring-green-500/50 ${
                        selectedId === s.id
                          ? "border-green-500/50 bg-green-500/8 shadow-sm"
                          : "border-[hsl(var(--border))] bg-[hsl(var(--background))]/40 hover:border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]/30"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 mb-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s.status)}`} />
                          <span className={`text-[11px] font-semibold truncate ${statusColor(s.status)}`}>
                            {statusLabel}
                          </span>
                        </div>
                        <span className="text-[10px] text-[hsl(var(--muted-foreground))] shrink-0">{timeAgo(s.startedAt)}</span>
                      </div>

                      <p className="text-xs text-[hsl(var(--foreground)/0.9)] font-medium truncate">
                        {(s.niches ?? []).slice(0, 2).join(", ")}{(s.niches ?? []).length > 2 ? " …" : ""}
                      </p>
                      <p className="text-[11px] text-[hsl(var(--muted-foreground))] truncate mt-0.5">
                        {(s.countries ?? []).join(", ")}
                      </p>

                      {/* Platforms + source */}
                      <div className="flex items-center gap-1 flex-wrap mt-1.5">
                        {s.sourceType && SOURCE_BADGES[s.sourceType] && (
                          <span className={`px-1.5 py-0.5 rounded text-[10px] border ${SOURCE_BADGES[s.sourceType].cls}`}>
                            {SOURCE_BADGES[s.sourceType].label}
                          </span>
                        )}
                        {(s.platforms ?? []).map((p) => (
                          <span
                            key={p}
                            title={PLATFORM_LABELS[p] ?? p}
                            className={`inline-flex items-center gap-0.5 px-1 py-0.5 rounded text-[10px] border ${PLATFORM_CLS[p] ?? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))]"}`}
                          >
                            <PlatformLogo id={p} className="w-2.5 h-2.5" />
                            {PLATFORM_LABELS[p] ?? p}
                          </span>
                        ))}
                      </div>

                      <div className="flex items-center gap-1.5 mt-2 text-[11px]">
                        <span className="text-[hsl(var(--foreground))] font-bold tabular-nums">{fmt(s.leadsCount)}</span>
                        <span className="text-[hsl(var(--muted-foreground))]">leads</span>
                        <span className="text-[hsl(var(--muted-foreground))]/60">·</span>
                        <span className="text-blue-400 tabular-nums">{fmt(s.emailCount)}</span>
                        <span className="text-[hsl(var(--muted-foreground))]">emails</span>
                      </div>

                      {(s.status === "running" || s.status === "paused") && (
                        <div className="mt-1.5">
                          <div className="h-1.5 bg-[hsl(var(--muted))] rounded-full overflow-hidden">
                            <div className="h-full bg-green-500 rounded-full" style={{ width: `${pctDone}%`, transition: "width 0.7s ease" }} />
                          </div>
                          <div className="flex items-center justify-between mt-1 text-[10px] text-[hsl(var(--muted-foreground))] tabular-nums">
                            <span>{pctDone}% of {fmt(s.targetVolume)}</span>
                            {s.status === "running" && s.leadsPerMinute !== undefined && (
                              <span className="text-yellow-400/80">{s.leadsPerMinute} leads/min</span>
                            )}
                          </div>
                        </div>
                      )}

                      {(s.status === "failed" || s.status === "completed") && (
                        <button
                          type="button"
                          data-testid={`btn-restart-${s.id}`}
                          disabled={!!actionLoading}
                          onClick={(e) => { e.stopPropagation(); sessionAction(s.id, "restart"); }}
                          className="mt-2 inline-flex items-center gap-1 px-2 py-1 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] text-[10px] font-medium rounded-md border border-[hsl(var(--border))] transition disabled:opacity-40"
                        >
                          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                          </svg>
                          Relaunch
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Collapsed mini-rail */
              <div className="flex-1 overflow-y-auto py-2 px-1.5 space-y-1.5" data-testid="sessions-rail">
                {sessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    data-testid={`session-mini-${s.id}`}
                    onClick={() => selectSession(s.id)}
                    title={`#${s.id} · ${s.status} · ${(s.niches ?? []).slice(0, 2).join(", ")} · ${fmt(s.leadsCount)} leads`}
                    className={`w-full flex flex-col items-center gap-0.5 rounded-lg border py-1.5 transition ${
                      selectedId === s.id
                        ? "border-green-500/50 bg-green-500/10"
                        : "border-transparent hover:border-[hsl(var(--border))] hover:bg-[hsl(var(--muted))]/40"
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${statusDot(s.status)}`} />
                    <span className="text-[10px] font-semibold text-[hsl(var(--foreground)/0.85)] tabular-nums">#{s.id}</span>
                    <span className="text-[9px] text-[hsl(var(--muted-foreground))] tabular-nums leading-none">{fmt(s.leadsCount)}</span>
                  </button>
                ))}
              </div>
            )}
          </aside>

          {/* Lead table area */}
          <div className="flex-1 min-w-0 space-y-3">

            {/* Mobile session picker */}
            <div className="md:hidden">
              <select data-testid="select-session" value={selectedId ?? ""}
                onChange={(e) => e.target.value && selectSession(Number(e.target.value))}
                className="w-full bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--foreground))] text-xs rounded-lg px-3 py-2">
                <option value="">Select a session...</option>
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{s.status}] {(s.niches ?? []).slice(0, 2).join(", ")} - {fmt(s.leadsCount)} leads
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
                    placeholder="Search name, firm, role, email, sector..."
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
                  <span className="text-xs text-[hsl(var(--muted-foreground))] shrink-0">{searchLoading ? "..." : fmt(searchTotal) + " results"}</span>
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
                      <option value="global">ðŸŒ Accepts Global Founders</option>
                      <option value="regional">ðŸ“ Region-Only</option>
                      <option value="unknown">Geo Unknown</option>
                    </select>
                                        <button type="button" data-testid={`btn-verify-emails-${selectedSession.id}`} disabled={verifyingEmails} onClick={() => verifySessionEmails(selectedSession.id)} title="Check emails" className="inline-flex items-center justify-center w-9 h-9 bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-300 rounded-lg border border-emerald-500/25 transition disabled:opacity-50 shrink-0">
                      <svg className={`w-4 h-4 ${verifyingEmails ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    </button>
                    <button type="button" data-testid={`btn-enrich-contacts-${selectedSession.id}`} disabled={enrichingContacts} onClick={() => enrichContacts(selectedSession.id)} title="Enrich contacts" className="inline-flex items-center justify-center w-9 h-9 bg-violet-600/15 hover:bg-violet-600/25 text-violet-300 rounded-lg border border-violet-500/25 transition disabled:opacity-50 shrink-0">
                      <svg className={`w-4 h-4 ${enrichingContacts ? 'animate-pulse' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
                    </button>
                    <button data-testid={`btn-csv-email-${selectedSession.id}`} onClick={() => downloadCSV(selectedSession.id, true)} title="Export emails CSV" aria-label="Export emails CSV" className="inline-flex items-center justify-center w-9 h-9 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--foreground)/0.85)] rounded-lg border border-[hsl(var(--border))] transition shrink-0">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg>
                    </button>
                    <button data-testid={`btn-csv-${selectedSession.id}`} onClick={() => downloadCSV(selectedSession.id, false)} title="Export all CSV" aria-label="Export all CSV" className="inline-flex items-center justify-center w-9 h-9 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted)/0.8)] text-[hsl(var(--foreground)/0.85)] rounded-lg border border-[hsl(var(--border))] transition shrink-0">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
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

            {isSearchMode && <p className="text-xs text-blue-400">Searching across all sessions...</p>}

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
              <div className="overflow-x-auto w-full min-w-0 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--card))]">
                {(leadsLoading && !isSearchMode) || (searchLoading && isSearchMode) ? (
                  <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground))] text-sm gap-2">
                    <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                    </svg>
                    {isSearchMode ? "Searching..." : "Loading leads..."}
                  </div>
                ) : displayLeads.length === 0 ? (
                  <div className="flex items-center justify-center py-16 text-[hsl(var(--muted-foreground))] text-sm">
                    {isSearchMode
                      ? `No results for "${debouncedQ}"`
                      : (pitchFormOnly || hasEmailOnly || contactOnly || investorTypeFilter || geoFocusFilter)
                        ? "No leads match the current filters"
                        : "No leads yet - scraping is starting..."}
                  </div>
                ) : (selectedSession?.sourceType && selectedSession.sourceType !== "google_maps") || displayLeads.some((l) => l.sourceType && l.sourceType !== "google_maps") ? (
                  <table className="w-full min-w-[980px] text-xs">
                    <thead>
                      <tr className="border-b border-[hsl(var(--border))]/80 text-left">
                        {[
                          ["Lead", ""],
                          ["Firm", "hidden sm:table-cell"],
                          ["Type", "hidden md:table-cell"],
                          ["Email", ""],
                          ["Pitch", ""],
                          ["Focus", "hidden lg:table-cell"],
                          ["Size", "hidden xl:table-cell"],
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
                          className="group border-b border-[hsl(var(--border))]/40 hover:bg-[hsl(var(--primary)/0.06)] transition-colors">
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
                            <span className="text-gray-200 font-medium truncate block">{lead.firmName || lead.address || "-"}</span>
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
                                  ðŸ“ Region-only
                                </span>
                              )}
                              {lead.roleTitle && <span className="text-[hsl(var(--muted-foreground))] truncate">{lead.roleTitle}</span>}
                            </div>
                          </td>
                          <td className="px-3 py-2 hidden md:table-cell">
                            {lead.investorType ? (
                              <span className="inline-flex px-1.5 py-0.5 bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 rounded text-[10px] whitespace-nowrap">
                                {lead.investorType}
                              </span>
                            ) : <span className="text-[hsl(var(--muted-foreground))]">-</span>}
                          </td>
                          <td className="px-3 py-2 max-w-[230px]">
                            {lead.email ? (
                              <div className="flex items-center gap-1 min-w-0">
                                {lead.emailVerified === 1 && (
                                  <svg className="w-3.5 h-3.5 text-emerald-400 shrink-0 opacity-80 group-hover:opacity-100" fill="currentColor" viewBox="0 0 20 20" aria-label="Verified email">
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
                                Pitch Us {"->"}
                              </a>
                            ) : lead.hasPitchForm === 1 ? (
                              <span className="px-1.5 py-0.5 bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 rounded text-[10px]">
                                Form Found
                              </span>
                            ) : (
                              <span className="text-gray-700">-</span>
                            )}
                          </td>
                          <td className="px-3 py-2 max-w-[160px] hidden md:table-cell">
                            {lead.stages && <span className="px-1.5 py-0.5 bg-purple-500/15 text-purple-300 rounded text-[10px] inline-block mr-1">{lead.stages}</span>}
                            <span className="text-[hsl(var(--muted-foreground))] truncate block">{lead.sectors || lead.niche}</span>
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--foreground)/0.85)] hidden lg:table-cell">
                            {lead.checkSize || lead.fundSize || <span className="text-gray-700">-</span>}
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
                                <span className="text-[hsl(var(--muted-foreground))]">-</span>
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
                              <span className="text-gray-700">-</span>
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
                ) : (
                  <table className="w-full min-w-[860px] text-xs">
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
                          className="group border-b border-[hsl(var(--border))]/40 hover:bg-[hsl(var(--primary)/0.06)] transition-colors">
                          <td className="px-3 py-2 max-w-[190px]">
                            <span className="font-medium text-[hsl(var(--foreground))] truncate block">{lead.name}</span>
                            {lead.contactName ? (
                              <span className="text-teal-300 truncate block mt-0.5" title={`${lead.contactName}${lead.contactRole ? ` - ${lead.contactRole}` : ""}`}>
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
                                  <svg className="w-3.5 h-3.5 text-emerald-400 shrink-0 opacity-80 group-hover:opacity-100" fill="currentColor" viewBox="0 0 20 20" aria-label="Verified email">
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
                              <span className="text-gray-700">-</span>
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
                              <span className="text-gray-700">-</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] hidden lg:table-cell">{lead.city}</td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] hidden xl:table-cell">{lead.country}</td>
                          <td className="px-3 py-2 whitespace-nowrap hidden lg:table-cell">
                            {lead.rating ? <span className="text-yellow-400">* {lead.rating}</span> : <span className="text-gray-700">-</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap text-[hsl(var(--muted-foreground))] tabular-nums hidden lg:table-cell">
                            {lead.reviewsCount != null ? lead.reviewsCount : <span className="text-gray-700">-</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden xl:table-cell">
                            {lead.website
                              ? <a href={lead.website} target="_blank" rel="noopener noreferrer"
                                  className="text-blue-400 hover:text-blue-300 truncate block max-w-[110px]">
                                  {lead.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                                </a>
                              : <span className="text-gray-700">-</span>}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap hidden xl:table-cell">
                            {lead.mapsUrl
                              ? <a href={lead.mapsUrl} target="_blank" rel="noopener noreferrer"
                                  className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground)/0.85)] underline">View</a>
                              : <span className="text-gray-700">-</span>}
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
                  {(leadsPage - 1) * LEADS_PER_PAGE + 1}-{Math.min(leadsPage * LEADS_PER_PAGE, leadsTotal)} of {fmt(leadsTotal)}
                </span>
                <div className="flex items-center gap-1.5">
                  <button disabled={leadsPage <= 1}
                    onClick={() => { const p = leadsPage - 1; setLeadsPage(p); fetchLeads(selectedId!, p); }}
                    className="px-2.5 py-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded text-xs hover:bg-[hsl(var(--muted)/0.8)] disabled:opacity-30 transition">{"<- Prev"}</button>
                  <span className="text-[hsl(var(--muted-foreground))] px-1 tabular-nums">p.{leadsPage}</span>
                  <button disabled={leadsPage * LEADS_PER_PAGE >= leadsTotal}
                    onClick={() => { const p = leadsPage + 1; setLeadsPage(p); fetchLeads(selectedId!, p); }}
                    className="px-2.5 py-1 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded text-xs hover:bg-[hsl(var(--muted)/0.8)] disabled:opacity-30 transition">{"Next ->"}</button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

