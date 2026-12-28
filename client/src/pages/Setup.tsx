import { useState, useCallback, useEffect, useMemo } from "react";
import type { User } from "../App";
import { COUNTRY_CITIES, ALL_COUNTRIES, getDefaultCities } from "../lib/locationData";

interface Props {
  user: User;
  onLaunched: () => void;
  onLogout: () => void;
  onGoToDashboard: () => void;
}

type SourceType = "all" | "web_investors" | "nfx_signal" | "linkedin_xray" | "twitter_xray" | "vc_websites" | "google_maps";

interface NfxListItem {
  slug: string;
  title: string;
  url: string;
}

const SOURCE_OPTIONS: Array<{
  id: SourceType;
  group: "investors" | "businesses" | "all";
  title: string;
  desc: string;
  badge: string;
}> = [
  {
    id: "all",
    group: "investors",
    title: "Investors (Unified - Recommended)",
    desc: "Finds angels/VCs/funds across public web, OpenVC, Crunchbase, firm sites, directories, and LinkedIn/X discovery. Email verified before saving.",
    badge: "Email required",
  },
  {
    id: "linkedin_xray",
    group: "investors",
    title: "LinkedIn platform (discovery)",
    desc: "Uses LinkedIn for discovery, then enriches on public web for verified email/social profile.",
    badge: "LinkedIn",
  },
  {
    id: "twitter_xray",
    group: "investors",
    title: "X (Twitter) platform (discovery)",
    desc: "Uses X/Twitter for discovery, then enriches on public web for verified email/social profile.",
    badge: "X/Twitter",
  },
  {
    id: "google_maps",
    group: "businesses",
    title: "Local Businesses (Google Maps)",
    desc: "Scrapes local businesses and enriches owner/founder contact + verified email from their website.",
    badge: "Local B2B",
  },
];

const SOURCE_GROUP_LABELS: Array<{ group: "all" | "investors" | "businesses"; label: string }> = [
  { group: "all", label: "Run everything" },
  { group: "investors", label: "Investor leads (angels, VCs, funds)" },
  { group: "businesses", label: "Business leads (local / B2B people)" },
];

const VOLUME_PRESETS = [25, 100, 500, 1_000, 5_000, 10_000];
const STAGE_PRESETS = ["Pre-Seed", "Seed", "Series A", "Series B+"];
const INVESTOR_TYPE_PRESETS = [
  "VC Firm",
  "Angel Investor",
  "Micro VC",
  "Seed Fund",
  "Family Office",
  "Accelerator",
  "Corporate VC",
  "Syndicate",
  "Growth Equity",
];
const ROLE_PRESETS = [
  "General Partner",
  "Managing Partner",
  "Angel Investor",
  "Venture Partner",
  "Principal",
  "Founder",
  "Head of Investments",
];
const SECTOR_PRESETS = ["AI", "SaaS", "Fintech", "B2B", "Healthcare", "Climate", "Crypto", "Consumer"];

const INVESTOR_PLATFORM_IDS = ["web", "linkedin", "twitter"] as const;

function platformDefaultsFor(sourceType: SourceType): string[] {
  switch (sourceType) {
    case "all":
      return ["web", "linkedin", "twitter"];
    case "linkedin_xray":
      return ["linkedin", "web"];
    case "twitter_xray":
      return ["twitter", "web"];
    case "google_maps":
      return ["google_maps"];
    default:
      return ["web"];
  }
}

function primaryPlatformFor(sourceType: SourceType): string {
  if (sourceType === "linkedin_xray") return "linkedin";
  if (sourceType === "twitter_xray") return "twitter";
  if (sourceType === "google_maps") return "google_maps";
  return "web";
}

/** Platforms that can never be unchecked for a source (primary + web enrichment). */
function lockedPlatformsFor(sourceType: SourceType): string[] {
  switch (sourceType) {
    case "linkedin_xray":
      return ["linkedin", "web"];
    case "twitter_xray":
      return ["twitter", "web"];
    case "all":
      return ["web"];
    case "google_maps":
      return ["google_maps"];
    default:
      return ["web"];
  }
}

function PlatformLogo({ id, className = "w-3.5 h-3.5" }: { id: string; className?: string }) {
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

export default function Setup({ user, onLaunched, onLogout, onGoToDashboard }: Props) {
  const [step, setStep] = useState(1);
  const [sourceType, setSourceType] = useState<SourceType>("all");

  // Shared / Niche inputs
  const [nichesRaw, setNichesRaw] = useState("");
  const [businessNichesRaw, setBusinessNichesRaw] = useState("");
  const [targetVolume, setTargetVolume] = useState(100);

  // NFX Signal specific
  const [nfxLists, setNfxLists] = useState<NfxListItem[]>([]);
  const [nfxListSearch, setNfxListSearch] = useState("");
  const [selectedNfxSlugs, setSelectedNfxSlugs] = useState<string[]>([]);
  const [selectedStages, setSelectedStages] = useState<string[]>(["Pre-Seed", "Seed"]);
  const [selectedInvestorTypes, setSelectedInvestorTypes] = useState<string[]>(["VC Firm", "Angel Investor", "Seed Fund"]);
  const [aiConfigured, setAiConfigured] = useState(false);

  // LinkedIn X-Ray specific
  const [selectedRoles, setSelectedRoles] = useState<string[]>(["General Partner", "Angel Investor"]);
  const [customRolesRaw, setCustomRolesRaw] = useState("");

  // VC Websites specific
  const [firmUrlsRaw, setFirmUrlsRaw] = useState("");

  // Locations
  const [countrySearch, setCountrySearch] = useState("");
  const [selectedCountries, setSelectedCountries] = useState<string[]>([]);
  const [citySelection, setCitySelection] = useState<Record<string, string[]>>({});
  const [expandedCountry, setExpandedCountry] = useState<string | null>(null);
  const [citySearch, setCitySearch] = useState<Record<string, string>>({});

  // Settings
  const [maxReviews, setMaxReviews] = useState(40);
  const [includePhone, setIncludePhone] = useState(true);
  const [includeEmailPatterns, setIncludeEmailPatterns] = useState(true);
  const [onlyWithPitchForm, setOnlyWithPitchForm] = useState(false);
  const [onlyGlobalFounders, setOnlyGlobalFounders] = useState(false);
  const [verifySmtp, setVerifySmtp] = useState(true);
  const [aiEnrich, setAiEnrich] = useState(false);
  // Platform selection — honored per source; web enrichment is always forced
  // on when LinkedIn or X/Twitter discovery is selected.
  const [platforms, setPlatforms] = useState<string[]>(() => platformDefaultsFor("all"));

  const chooseSource = (next: SourceType) => {
    setSourceType(next);
    setPlatforms(platformDefaultsFor(next));
  };

  const togglePlatform = (id: string) => {
    setPlatforms((prev) => {
      if (lockedPlatformsFor(sourceType).includes(id)) return prev;
      let next = prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id];
      const hasSocial = next.includes("linkedin") || next.includes("twitter");
      if (hasSocial && !next.includes("web")) next = ["web", ...next];
      if (!next.includes("web") && !hasSocial) {
        next = next.filter((p) => p !== "linkedin" && p !== "twitter");
      }
      if (next.length === 0) next = [primaryPlatformFor(sourceType)];
      return Array.from(new Set(next));
    });
  };

  const effectivePlatformsForLaunch = (): string[] => {
    if (sourceType === "google_maps") return ["google_maps"];
    const out = new Set(platforms);
    if (sourceType === "linkedin_xray") out.add("linkedin");
    if (sourceType === "twitter_xray") out.add("twitter");
    if (out.has("linkedin") || out.has("twitter")) out.add("web");
    if (out.size === 0) out.add(primaryPlatformFor(sourceType));
    if (sourceType === "all" && businessNiches.length > 0) out.add("google_maps");
    return Array.from(out);
  };

  const microVcFastPath = selectedInvestorTypes.length === 1 && selectedInvestorTypes[0] === "Micro VC";

  const applyMicroVcPreset = () => {
    setSelectedInvestorTypes(["Micro VC"]);
    if (!nichesRaw.trim()) setNichesRaw("Healthcare, Medical Imaging");
  };

  const [launching, setLaunching] = useState(false);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);

  const showToast = (msg: string, err = false) => {
    setToast({ msg, err });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    fetch("/api/scraper/meta")
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.nfxLists)) setNfxLists(d.nfxLists);
        setAiConfigured(Boolean(d.aiConfigured));
      })
      .catch(() => {});
  }, []);

  const niches = useMemo(
    () => nichesRaw.split(",").map((n) => n.trim()).filter(Boolean),
    [nichesRaw],
  );

  const businessNiches = useMemo(
    () => businessNichesRaw.split(",").map((n) => n.trim()).filter(Boolean),
    [businessNichesRaw],
  );

  const roles = useMemo(() => {
    const custom = customRolesRaw.split(",").map((r) => r.trim()).filter(Boolean);
    return Array.from(new Set([...selectedRoles, ...custom]));
  }, [selectedRoles, customRolesRaw]);

  const firmUrls = useMemo(
    () => firmUrlsRaw.split(/[\n,]+/).map((u) => u.trim()).filter(Boolean),
    [firmUrlsRaw],
  );

  const allSelectedCities = Object.values(citySelection).flat();
  const cityCountryMap: Record<string, string> = {};
  for (const [country, cities] of Object.entries(citySelection)) {
    cities.forEach((c) => { cityCountryMap[c] = country; });
  }

  const filteredCountries = ALL_COUNTRIES.filter((c) =>
    c.toLowerCase().includes(countrySearch.toLowerCase()),
  );

  const filteredNfxLists = useMemo(() => {
    const q = nfxListSearch.trim().toLowerCase();
    const base = q
      ? nfxLists.filter((l) => l.title.toLowerCase().includes(q) || l.slug.toLowerCase().includes(q))
      : nfxLists;
    return base.slice(0, 60);
  }, [nfxLists, nfxListSearch]);

  const toggleCountry = useCallback((country: string) => {
    setSelectedCountries((prev) => {
      if (prev.includes(country)) {
        setCitySelection((p) => { const n = { ...p }; delete n[country]; return n; });
        setExpandedCountry((e) => (e === country ? null : e));
        return prev.filter((c) => c !== country);
      }
      setCitySelection((p) => ({ ...p, [country]: getDefaultCities(country) }));
      setExpandedCountry(country);
      return [...prev, country];
    });
  }, []);

  const toggleCity = useCallback((country: string, city: string) => {
    setCitySelection((p) => {
      const cur = p[country] ?? [];
      return { ...p, [country]: cur.includes(city) ? cur.filter((c) => c !== city) : [...cur, city] };
    });
  }, []);

  const toggleItem = (list: string[], setList: (v: string[]) => void, item: string) => {
    setList(list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);
  };

  const addQuickNiche = (tag: string) => {
    const cur = nichesRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (cur.some((c) => c.toLowerCase() === tag.toLowerCase())) return;
    setNichesRaw([...cur, tag].join(", "));
  };

  const validateStep1 = (): string | null => {
    if (sourceType === "google_maps" && !niches.length) {
      return "Add at least one business niche";
    }
    if (sourceType === "all") {
      const hasInvestorInput =
        niches.length > 0 ||
        selectedStages.length > 0 ||
        selectedInvestorTypes.length > 0 ||
        selectedNfxSlugs.length > 0 ||
        firmUrls.length > 0;
      const hasBusinessInput = businessNiches.length > 0;
      if (!hasInvestorInput && !hasBusinessInput) {
        return "Add at least one investor sector/type or one business niche";
      }
      if (hasBusinessInput && !allSelectedCities.length) {
        return "Select at least one city for the local business part";
      }
      return null;
    }
    if (sourceType === "web_investors" && !niches.length && !selectedStages.length && !selectedInvestorTypes.length) {
      return "Pick at least one investor type, sector, or stage";
    }
    if (sourceType === "nfx_signal" && !niches.length && !selectedNfxSlugs.length && !selectedStages.length && !selectedInvestorTypes.length) {
      return "Pick at least one sector, stage, investor type, or NFX list";
    }
    if ((sourceType === "linkedin_xray" || sourceType === "twitter_xray") && !niches.length && !roles.length && !selectedInvestorTypes.length) {
      return "Enter keywords or select at least one role";
    }
    if (sourceType === "vc_websites" && !niches.length && !firmUrls.length && !selectedInvestorTypes.length) {
      return "Enter VC firm URLs, investor types, or search keywords";
    }
    return null;
  };

  const launch = async () => {
    const err1 = validateStep1();
    if (err1) { showToast(err1, true); setStep(1); return; }
    if (sourceType === "google_maps" && !allSelectedCities.length) {
      showToast("Select at least one city for Google Maps", true);
      setStep(2);
      return;
    }

    setLaunching(true);
    try {
      const res = await fetch("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-user-id": String(user.id) },
        body: JSON.stringify({
          sourceType,
          niches,
          businessNiches,
          cities: allSelectedCities,
          countries: selectedCountries,
          cityCountryMap,
          maxReviews,
          targetVolume,
          includePhone: includePhone ? 1 : 0,
          nfxListSlugs: selectedNfxSlugs,
          firmUrls,
          stages: selectedStages,
          roles,
          investorTypes: selectedInvestorTypes,
          includeEmailPatterns,
          onlyWithPitchForm,
          onlyGlobalFounders,
          verifySmtp,
          aiEnrich,
          platforms: effectivePlatformsForLaunch(),
        }),
      });
      if (!res.ok) {
        const e = await res.json();
        throw new Error(e.message || "Launch failed");
      }
      showToast("Scrape launched!");
      setTimeout(onLaunched, 700);
    } catch (e: any) {
      showToast(e.message, true);
    } finally {
      setLaunching(false);
    }
  };

  const inputCls = "w-full px-3.5 py-2.5 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-[hsl(var(--foreground))] placeholder-[hsl(var(--muted-foreground))] text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary)/0.35)] focus:border-[hsl(var(--primary)/0.6)] transition";
  const btnPrimary = "w-full py-2.5 bg-[hsl(var(--primary))] hover:opacity-90 text-black font-semibold rounded-lg text-sm transition disabled:opacity-50 disabled:cursor-not-allowed";
  const card = "bg-[hsl(var(--card))] rounded-2xl border border-[hsl(var(--border))] p-5 sm:p-6 shadow-sm";
  const isInvestorMode = sourceType !== "google_maps";

  return (
    <div className="min-h-full text-[hsl(var(--foreground))]">
      {toast && (
        <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl border ${toast.err ? "bg-red-500/15 border-red-500/40 text-red-200" : "bg-emerald-500/15 border-emerald-500/40 text-emerald-200"}`}>
          {toast.msg}
        </div>
      )}

      <div className="border-b border-[hsl(var(--border))] bg-[hsl(var(--card)/0.7)] backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <p className="text-[11px] uppercase tracking-[0.18em] text-[hsl(var(--muted-foreground))] font-semibold">Lead acquisition</p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-[hsl(var(--foreground))]">New Scrape</h1>
              <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))] max-w-2xl">Pick a source, define who you want, then launch. Clean targeting keeps investors and local businesses separate.</p>
            </div>
            <div className="flex items-center gap-2 text-xs flex-wrap">
              <span className="px-2.5 py-1.5 rounded-lg bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]">
                Source: <span className="text-[hsl(var(--foreground))] font-medium">{SOURCE_OPTIONS.find(o => o.id === sourceType)?.title ?? sourceType}</span>
              </span>
              <span className="px-2.5 py-1.5 rounded-lg bg-[hsl(var(--muted))] border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]">
                Target: <span className="text-[hsl(var(--foreground))] font-medium">{targetVolume.toLocaleString()}</span>
              </span>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 sm:grid-cols-3 gap-2">
            {([
              { n: 1 as const, label: "Source & Targets", hint: "Who to find" },
              { n: 2 as const, label: isInvestorMode ? "Locations (Optional)" : "Locations", hint: isInvestorMode ? "Narrow by geography" : "Where to search" },
              { n: 3 as const, label: "Settings & Launch", hint: "Quality & speed" },
            ]).map(({ n, label, hint }) => {
              const active = step === n;
              const done = step > n;
              return (
                <button key={n} onClick={() => setStep(n)} data-testid={`tab-step-${n}`} className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${active ? "bg-[hsl(var(--primary)/0.12)] border-[hsl(var(--primary)/0.45)] text-[hsl(var(--foreground))] shadow-sm" : "bg-[hsl(var(--muted)/0.35)] border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--primary)/0.25)] hover:text-[hsl(var(--foreground))]"}`}>
                  <span className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 ${active ? "bg-[hsl(var(--primary))] text-black" : done ? "bg-emerald-500/20 text-emerald-300" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"}`}>{done ? "OK" : n}</span>
                  <span className="min-w-0">
                    <span className="block text-sm font-medium leading-tight">{label}</span>
                    <span className="block text-[11px] opacity-70 leading-tight mt-0.5">{hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">

        {/* ── STEP 1 ── */}
        {step === 1 && (
          <div className="space-y-5">
            {/* Source Picker */}
            <div className={card + " space-y-4"}>
              <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">1. Choose Lead Source</h2>
              {SOURCE_GROUP_LABELS.map(({ group, label }) => {
                const opts = SOURCE_OPTIONS.filter((o) => o.group === group);
                if (opts.length === 0) return null;
                return (
                  <div key={group} className="space-y-2">
                    <p className="text-[11px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] font-semibold">{label}</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {opts.map((opt) => {
                        const active = sourceType === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-testid={`source-${opt.id}`}
                            onClick={() => chooseSource(opt.id)}
                            className={`text-left p-3.5 rounded-xl border transition ${
                              active
                                ? "bg-[hsl(var(--primary)/0.12)] border-[hsl(var(--primary)/0.5)] ring-1 ring-[hsl(var(--primary)/0.3)]"
                                : "bg-[hsl(var(--muted)/0.6)] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            } ${opt.id === "all" ? "sm:col-span-2" : ""}`}
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <span className={`mt-0.5 shrink-0 flex items-center justify-center w-6 h-6 rounded-md ${
                                active ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                              }`}>
                                <PlatformLogo id={opt.id === "linkedin_xray" ? "linkedin" : opt.id === "twitter_xray" ? "twitter" : opt.id === "google_maps" ? "google_maps" : "web"} className="w-3.5 h-3.5" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start justify-between gap-2 mb-1 min-w-0">
                                  <span className={`text-xs font-semibold leading-snug ${active ? "text-[hsl(var(--primary))]" : "text-[hsl(var(--foreground))]"}`}>
                                    {opt.title}
                                  </span>
                                  <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    active ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                  }`}>
                                    {opt.badge}
                                  </span>
                                </div>
                                <p className="text-[11px] text-[hsl(var(--muted-foreground))] leading-relaxed">{opt.desc}</p>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Source-specific target configuration */}
            <div className={card + " space-y-5"}>
              {(sourceType === "web_investors" || sourceType === "nfx_signal" || sourceType === "vc_websites" || sourceType === "all") && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">Investor Types</label>
                    <div className="flex items-center gap-2 text-[11px] flex-wrap">
                      <button
                        type="button"
                        data-testid="preset-micro-vc-fast"
                        onClick={applyMicroVcPreset}
                        className={`px-2 py-0.5 rounded-md border font-medium transition ${
                          microVcFastPath
                            ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                            : "bg-amber-500/10 text-amber-300 border-amber-500/25 hover:border-amber-400/50"
                        }`}
                      >
                        ⚡ Micro VC fast path
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedInvestorTypes([...INVESTOR_TYPE_PRESETS])}
                        className="text-[hsl(var(--primary))] hover:text-[hsl(var(--primary))] underline underline-offset-2"
                      >
                        Select all
                      </button>
                      <span className="text-gray-700">·</span>
                      <button
                        type="button"
                        onClick={() => setSelectedInvestorTypes([])}
                        className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground)/0.85)] underline underline-offset-2"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  {microVcFastPath && (
                    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200 leading-relaxed">
                      <img src="/favicon.svg" alt="" className="w-3.5 h-3.5 shrink-0" draggable={false} />
                      <span>
                        <strong>Micro VC fast path:</strong> targeted micro-VC, solo-GP, first-check and nano-fund queries run with verified email + official website links on every lead.
                      </span>
                    </div>
                  )}
                  <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                    Pick every type to keep everything we find (angels, funds, accelerators, family offices…).
                    Pick a few to only keep those. {selectedInvestorTypes.length}/{INVESTOR_TYPE_PRESETS.length} selected.
                  </p>
                  <div className="space-y-2">
                    {[
                      { label: "Individual / Angel", items: ["Angel Investor", "Syndicate"] },
                      { label: "VC Funds", items: ["VC Firm", "Micro VC", "Seed Fund", "Growth Equity", "Accelerator"] },
                      { label: "Strategic / Other", items: ["Corporate VC", "Family Office"] },
                    ].map((group) => (
                      <div key={group.label}>
                        <p className="text-[10px] uppercase tracking-wider text-[hsl(var(--muted-foreground))] mb-1.5">{group.label}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {group.items.filter((tp) => INVESTOR_TYPE_PRESETS.includes(tp)).map((tp) => {
                            const sel = selectedInvestorTypes.includes(tp);
                            return (
                              <button
                                key={tp}
                                type="button"
                                data-testid={`investor-type-${tp}`}
                                onClick={() => toggleItem(selectedInvestorTypes, setSelectedInvestorTypes, tp)}
                                className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                                  sel ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/40" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                                }`}
                              >
                                {tp}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {sourceType !== "google_maps" && (
                <div className="p-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/25 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Platforms <span className="text-[11px] font-normal text-[hsl(var(--muted-foreground))]">— selected platforms run in parallel</span></p>
                      <p className="text-[11px] text-[hsl(var(--muted-foreground))] mt-0.5">
                        Primary platform for {SOURCE_OPTIONS.find((o) => o.id === sourceType)?.title ?? sourceType} is locked on. Web enrichment always runs with LinkedIn/X so emails can be verified.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        data-testid="platforms-select-all"
                        onClick={() => setPlatforms(["web", "linkedin", "twitter"])}
                        className="text-[hsl(var(--primary))] underline underline-offset-2"
                      >
                        Select all
                      </button>
                      <span className="text-gray-700">·</span>
                      <button
                        type="button"
                        data-testid="platforms-reset"
                        onClick={() => setPlatforms(platformDefaultsFor(sourceType))}
                        className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] underline underline-offset-2"
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {INVESTOR_PLATFORM_IDS.map((id) => {
                      const on = platforms.includes(id);
                      const locked = lockedPlatformsFor(sourceType).includes(id);
                      const meta: Record<string, { label: string; hint: string }> = {
                        web: { label: "Web / Directories", hint: "OpenVC, Crunchbase, firm sites" },
                        linkedin: { label: "LinkedIn", hint: "People + firm discovery" },
                        twitter: { label: "X / Twitter", hint: "Investor profiles + enrichment" },
                      };
                      return (
                        <button
                          key={id}
                          type="button"
                          data-testid={`platform-${id}`}
                          onClick={() => togglePlatform(id)}
                          aria-pressed={on}
                          title={locked ? `${meta[id].label} is required for this source` : on ? `Disable ${meta[id].label}` : `Enable ${meta[id].label}`}
                          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs border transition ${
                            on
                              ? "bg-[hsl(var(--primary)/0.14)] border-[hsl(var(--primary)/0.45)] text-[hsl(var(--foreground))]"
                              : "bg-[hsl(var(--background))] border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))] hover:border-[hsl(var(--primary)/0.35)]"
                          } ${locked ? "cursor-default" : ""}`}
                        >
                          <span className={`shrink-0 ${on ? "text-[hsl(var(--primary))]" : ""}`}>
                            <PlatformLogo id={id} className="w-4 h-4" />
                          </span>
                          <span className="text-left leading-tight">
                            <span className="block font-medium">{meta[id].label}{locked ? " 🔒" : ""}</span>
                            <span className="block text-[10px] opacity-70">{meta[id].hint}</span>
                          </span>
                          <span className={`ml-1 w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                            on ? "bg-[hsl(var(--primary))] text-black" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                          }`}>
                            {on ? "✓" : ""}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {sourceType === "all" && businessNiches.length > 0 && (
                    <p className="text-[11px] text-amber-300/90 flex items-center gap-1.5">
                      <PlatformLogo id="web" className="w-3 h-3" />
                      Google Maps local-business step will also run because business niches were entered.
                    </p>
                  )}
                </div>
              )}

              {sourceType === "all" && (
                <>
                  <div className="space-y-2 pt-2 border-t border-[hsl(var(--border))]">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Investor Sectors / Keywords <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span>
                    </label>
                    <div className="flex flex-wrap gap-1 mb-1">
                      {SECTOR_PRESETS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => addQuickNiche(tag)}
                          className="px-2 py-0.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] border border-[hsl(var(--border))] rounded text-[11px] transition"
                        >
                          + {tag}
                        </button>
                      ))}
                    </div>
                    <input
                      data-testid="input-niches"
                      placeholder="AI, SaaS, Fintech, B2B, Biotech, Climate..."
                      value={nichesRaw}
                      onChange={(e) => setNichesRaw(e.target.value)}
                      className={inputCls}
                    />
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">Target Funding Stages</label>
                    <div className="flex flex-wrap gap-1.5">
                      {STAGE_PRESETS.map((st) => {
                        const sel = selectedStages.includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => toggleItem(selectedStages, setSelectedStages, st)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                              sel ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-[hsl(var(--border))]">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Local Business Niches <span className="text-[hsl(var(--muted-foreground))]">(Google Maps part — optional, comma-separated)</span>
                    </label>
                    <textarea
                      data-testid="input-business-niches"
                      placeholder="plumbers, electricians, dentists, roofers, landscaping..."
                      value={businessNichesRaw}
                      onChange={(e) => setBusinessNichesRaw(e.target.value)}
                      rows={2}
                      className={inputCls + " resize-none"}
                    />
                    {businessNiches.length > 0 && (
                      <p className="text-[11px] text-amber-400/90">
                        Requires at least one city in step 2 — the local business part searches “niche in city”.
                      </p>
                    )}
                  </div>
                </>
              )}

              {sourceType === "web_investors" && (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">Target Funding Stages</label>
                    <div className="flex flex-wrap gap-1.5">
                      {STAGE_PRESETS.map((st) => {
                        const sel = selectedStages.includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => toggleItem(selectedStages, setSelectedStages, st)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                              sel ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Sectors / Investor Focus <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span>
                    </label>
                    <div className="flex flex-wrap gap-1 mb-1">
                      {SECTOR_PRESETS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => addQuickNiche(tag)}
                          className="px-2 py-0.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] border border-[hsl(var(--border))] rounded text-[11px] transition"
                        >
                          + {tag}
                        </button>
                      ))}
                    </div>
                    <input
                      data-testid="input-niches"
                      placeholder="AI, SaaS, Fintech, B2B, Biotech, Climate..."
                      value={nichesRaw}
                      onChange={(e) => setNichesRaw(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </>
              )}

              {sourceType === "nfx_signal" && (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">Investment Stages</label>
                    <div className="flex flex-wrap gap-1.5">
                      {STAGE_PRESETS.map((st) => {
                        const sel = selectedStages.includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => toggleItem(selectedStages, setSelectedStages, st)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                              sel ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            }`}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Sectors / Keywords <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span>
                    </label>
                    <div className="flex flex-wrap gap-1 mb-1">
                      {SECTOR_PRESETS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => addQuickNiche(tag)}
                          className="px-2 py-0.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] border border-[hsl(var(--border))] rounded text-[11px] transition"
                        >
                          + {tag}
                        </button>
                      ))}
                    </div>
                    <input
                      data-testid="input-niches"
                      placeholder="AI, SaaS, Fintech, ClimateTech, B2B..."
                      value={nichesRaw}
                      onChange={(e) => setNichesRaw(e.target.value)}
                      className={inputCls}
                    />
                  </div>

                  <div className="space-y-2 pt-2 border-t border-[hsl(var(--border))]">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                        Specific NFX Signal Lists <span className="text-[hsl(var(--muted-foreground))]">({nfxLists.length} available)</span>
                      </label>
                      {selectedNfxSlugs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedNfxSlugs([])}
                          className="text-[11px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] underline"
                        >
                          Clear ({selectedNfxSlugs.length})
                        </button>
                      )}
                    </div>
                    <input
                      placeholder="Filter NFX lists (e.g. ai, fintech, marketplaces, pre-seed)..."
                      value={nfxListSearch}
                      onChange={(e) => setNfxListSearch(e.target.value)}
                      className={inputCls + " py-2 text-xs"}
                    />
                    <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto pr-1">
                      {filteredNfxLists.map((l) => {
                        const sel = selectedNfxSlugs.includes(l.slug);
                        return (
                          <button
                            key={l.slug}
                            type="button"
                            onClick={() => toggleItem(selectedNfxSlugs, setSelectedNfxSlugs, l.slug)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] border transition ${
                              sel ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            }`}
                          >
                            {l.title}
                          </button>
                        );
                      })}
                      {nfxLists.length === 0 && (
                        <p className="text-xs text-[hsl(var(--muted-foreground))] py-2">Loading NFX Signal lists (or match automatically by sectors & stages above)…</p>
                      )}
                    </div>
                  </div>
                </>
              )}

              {(sourceType === "linkedin_xray" || sourceType === "twitter_xray") && (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">Target Roles / Titles</label>
                    <div className="flex flex-wrap gap-1.5">
                      {ROLE_PRESETS.map((r) => {
                        const sel = selectedRoles.includes(r);
                        return (
                          <button
                            key={r}
                            type="button"
                            onClick={() => toggleItem(selectedRoles, setSelectedRoles, r)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                              sel ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"
                            }`}
                          >
                            {r}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      placeholder="Custom roles (comma-separated, e.g. Seed Investor, Family Office, VP Engineering)"
                      value={customRolesRaw}
                      onChange={(e) => setCustomRolesRaw(e.target.value)}
                      className={inputCls}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Industries / Keywords <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span>
                    </label>
                    <textarea
                      data-testid="input-niches"
                      placeholder="Venture Capital, Seed Stage, AI Startups, Fintech, B2B SaaS..."
                      value={nichesRaw}
                      onChange={(e) => setNichesRaw(e.target.value)}
                      rows={2}
                      className={inputCls + " resize-none"}
                    />
                  </div>
                </>
              )}

              {sourceType === "vc_websites" && (
                <>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      VC Firm URLs / Domains <span className="text-[hsl(var(--muted-foreground))]">(optional, one per line or comma-separated)</span>
                    </label>
                    <textarea
                      placeholder={"nfx.com\nfirstround.com\na16z.com\nkhoslaventures.com"}
                      value={firmUrlsRaw}
                      onChange={(e) => setFirmUrlsRaw(e.target.value)}
                      rows={4}
                      className={inputCls + " font-mono text-xs resize-none"}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-[hsl(var(--foreground)/0.85)]">
                      Or Auto-Discover VC Firms by Sector / Thesis <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span>
                    </label>
                    <input
                      data-testid="input-niches"
                      placeholder="AI seed fund, fintech venture capital, climate tech VC..."
                      value={nichesRaw}
                      onChange={(e) => setNichesRaw(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                </>
              )}

              {sourceType === "google_maps" && (
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">What business niches to scrape?</h2>
                  <label className="text-xs text-[hsl(var(--muted-foreground))]">Niches <span className="text-[hsl(var(--muted-foreground))]">(comma-separated)</span></label>
                  <textarea
                    data-testid="input-niches"
                    placeholder="plumbers, electricians, HVAC companies, dentists, roofers, landscaping, ..."
                    value={nichesRaw}
                    onChange={(e) => setNichesRaw(e.target.value)}
                    rows={3}
                    className={inputCls + " resize-none"}
                  />
                  {niches.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-1">
                      {niches.map((n) => (
                        <span key={n} className="px-2 py-0.5 bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border border-green-500/30 rounded text-xs">{n}</span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Target Volume */}
              <div className="space-y-2 pt-2 border-t border-[hsl(var(--border))]">
                <label className="text-xs text-[hsl(var(--muted-foreground))]">Target leads</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {VOLUME_PRESETS.map((v) => (
                    <button key={v} type="button" data-testid={`preset-${v}`} onClick={() => setTargetVolume(v)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${targetVolume === v
                        ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"}`}>
                      {v.toLocaleString()}
                    </button>
                  ))}
                </div>
                <input data-testid="input-volume" type="number" min={1} max={500000} value={targetVolume}
                  onChange={(e) => setTargetVolume(Math.max(1, parseInt(e.target.value) || 1))}
                  className={inputCls + " w-36"} />
              </div>
            </div>

            <button
              data-testid="btn-next-1"
              onClick={() => {
                const err = validateStep1();
                if (err) { showToast(err, true); return; }
                setStep(2);
              }}
              className={btnPrimary}
            >
              {isInvestorMode ? "Continue to Locations (Optional) →" : "Continue to Locations →"}
            </button>
          </div>
        )}

        {/* ── STEP 2 ── */}
        {step === 2 && (
          <div className="space-y-4">
            {isInvestorMode && (
              <div className="bg-blue-500/10 border border-blue-500/25 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-blue-200">
                  {sourceType === "all" && businessNiches.length > 0
                    ? <>Cities are required for the local business part of <strong>All Sources</strong>. Investors are searched globally unless you filter here.</>
                    : <>Location filtering is optional for <strong>{SOURCE_OPTIONS.find((s) => s.id === sourceType)?.title}</strong>. Leave empty to search globally.</>}
                </p>
                {!(sourceType === "all" && businessNiches.length > 0) && (
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-[hsl(var(--foreground))] text-xs font-medium rounded-lg transition"
                  >
                    Search Globally →
                  </button>
                )}
              </div>
            )}

            <div className={card + " space-y-3"}>
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">Select Countries</h2>
                {selectedCountries.length > 0 && (
                  <span className="px-2 py-0.5 bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border border-green-500/30 rounded text-xs">
                    {selectedCountries.length} selected
                  </span>
                )}
              </div>
              <div className="relative">
                <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[hsl(var(--muted-foreground))]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input data-testid="input-country-search" placeholder="Search countries..."
                  value={countrySearch} onChange={(e) => setCountrySearch(e.target.value)}
                  className="w-full pl-8 pr-3.5 py-2 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-[hsl(var(--foreground))] placeholder-[hsl(var(--muted-foreground))] text-xs focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary)/0.35)] transition" />
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto pr-1">
                {filteredCountries.map((country) => {
                  const sel = selectedCountries.includes(country);
                  return (
                    <button key={country} type="button" data-testid={`btn-country-${country}`} onClick={() => toggleCountry(country)}
                      className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${sel
                        ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"}`}>
                      {sel && (
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                      {country}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedCountries.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <h3 className="text-sm font-semibold text-[hsl(var(--foreground))]">Cities</h3>
                  <span className="text-xs text-[hsl(var(--muted-foreground))]">{allSelectedCities.length} selected total</span>
                </div>
                {selectedCountries.map((country) => {
                  const allCities = COUNTRY_CITIES[country] ?? [];
                  const selected = citySelection[country] ?? [];
                  const open = expandedCountry === country;
                  return (
                    <div key={country} className="bg-[hsl(var(--card))] rounded-xl border border-[hsl(var(--border))] overflow-hidden">
                      <button type="button" data-testid={`btn-expand-${country}`} onClick={() => setExpandedCountry(open ? null : country)}
                        className="w-full flex items-center justify-between px-4 py-3 hover:bg-[hsl(var(--muted))]/50 transition-colors">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-[hsl(var(--foreground))]">{country}</span>
                          <span className={`px-1.5 py-0.5 rounded text-xs border ${selected.length > 0
                            ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-green-500/30" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-gray-600"}`}>
                            {selected.length}/{allCities.length}
                          </span>
                        </div>
                        <svg className={`w-4 h-4 text-[hsl(var(--muted-foreground))] transition-transform ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                        </svg>
                      </button>
                      {open && (
                        <div className="border-t border-[hsl(var(--border))] px-4 pb-4 pt-3 space-y-3">
                          <div className="relative">
                            <input
                              data-testid={`input-city-search-${country}`}
                              placeholder={`Search cities in ${country}…`}
                              value={citySearch[country] ?? ""}
                              onChange={(e) => setCitySearch((p) => ({ ...p, [country]: e.target.value }))}
                              className="w-full px-3 py-1.5 bg-[hsl(var(--muted))] border border-[hsl(var(--border))] rounded-lg text-[hsl(var(--foreground))] placeholder-gray-600 text-xs focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary)/0.35)] transition"
                            />
                          </div>
                          <div className="flex items-center gap-3 text-xs">
                            <button type="button" onClick={() => setCitySelection((p) => ({ ...p, [country]: [...allCities] }))}
                              className="text-[hsl(var(--primary))] hover:text-[hsl(var(--primary))] underline underline-offset-2">All {allCities.length}</button>
                            <span className="text-gray-700">·</span>
                            <button type="button" onClick={() => setCitySelection((p) => ({ ...p, [country]: getDefaultCities(country) }))}
                              className="text-blue-400 hover:text-blue-300 underline underline-offset-2">Top 30</button>
                            <span className="text-gray-700">·</span>
                            <button type="button" onClick={() => setCitySelection((p) => ({ ...p, [country]: [] }))}
                              className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--muted-foreground))] underline underline-offset-2">None</button>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 max-h-64 overflow-y-auto">
                            {allCities
                              .filter((c) => !citySearch[country] || c.toLowerCase().includes(citySearch[country].toLowerCase()))
                              .map((city) => {
                                const checked = selected.includes(city);
                                return (
                                  <label key={city} className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg cursor-pointer text-xs select-none transition ${
                                    checked ? "bg-green-500/10 text-[hsl(var(--primary))]" : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]"}`}>
                                    <input type="checkbox" checked={checked} onChange={() => toggleCity(country, city)}
                                      className="w-3 h-3 accent-green-500 shrink-0" />
                                    <span className="truncate">{city}</span>
                                  </label>
                                );
                              })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex gap-3">
              <button type="button" onClick={() => setStep(1)} className="flex-1 py-2.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] font-medium rounded-lg text-sm border border-[hsl(var(--border))] transition">Back</button>
              <button type="button" data-testid="btn-next-2" onClick={() => {
                if (sourceType === "google_maps" && !allSelectedCities.length) {
                  showToast("Select at least one city", true);
                  return;
                }
                if (sourceType === "all" && businessNiches.length > 0 && !allSelectedCities.length) {
                  showToast("Select at least one city for the local business part", true);
                  return;
                }
                setStep(3);
              }} className="flex-1 py-2.5 bg-[hsl(var(--primary))] hover:opacity-90 text-[hsl(var(--foreground))] font-semibold rounded-lg text-sm transition">
                Continue to Settings →
              </button>
            </div>
          </div>
        )}

        {/* ── STEP 3 ── */}
        {step === 3 && (
          <div className="space-y-5">
            <div className={card + " space-y-5"}>
              <h2 className="text-sm font-semibold text-[hsl(var(--foreground))]">Scraping Settings</h2>

              {sourceType === "google_maps" ? (
                <>
                  <div className="space-y-2">
                    <label className="text-xs text-[hsl(var(--foreground)/0.85)] font-medium">Max Reviews Filter</label>
                    <div className="flex items-start gap-3">
                      <input data-testid="input-max-reviews" type="number" min={0} max={100000} value={maxReviews}
                        onChange={(e) => setMaxReviews(Math.max(0, parseInt(e.target.value) || 0))}
                        className={inputCls + " w-28 shrink-0"} />
                      <p className="text-xs text-[hsl(var(--muted-foreground))] leading-relaxed mt-1">
                        Only scrapes businesses with{" "}
                        <span className="text-[hsl(var(--foreground)/0.85)]">{maxReviews > 0 ? `≤ ${maxReviews} reviews` : "any number of reviews"}</span>.
                      </p>
                    </div>
                    <div className="flex gap-1.5 flex-wrap">
                      {[20, 40, 100, 0].map((v) => (
                        <button key={v} type="button" onClick={() => setMaxReviews(v)}
                          className={`px-2.5 py-1 rounded text-xs border transition ${maxReviews === v
                            ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border-[hsl(var(--primary)/0.4)]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] border-[hsl(var(--border))] hover:border-[hsl(var(--primary)/0.35)]"}`}>
                          {v === 0 ? "No limit" : `≤ ${v} reviews`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-[hsl(var(--border))]">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Include Phone Numbers</p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">Business numbers from Google Maps, plus direct/mobile numbers found on the website.</p>
                    </div>
                    <button type="button" data-testid="switch-phone" onClick={() => setIncludePhone(!includePhone)}
                      className={`relative w-10 h-6 rounded-full transition-colors ${includePhone ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${includePhone ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>

                  <div className="pt-4 border-t border-[hsl(var(--border))]">
                    <p className="text-sm font-medium text-[hsl(var(--foreground))]">People-First Contact Enrichment</p>
                    <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                      Every lead with a website is scanned for the owner/founder&apos;s real name and role, a direct phone,
                      the founding year / years in business, and the most personal email available. Named mailboxes always
                      beat info@, and guesses are only used when the site publishes nothing better.
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Only Investors With &ldquo;Pitch Us&rdquo; / Application Form</p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                        Checks each investor site for <code className="text-[hsl(var(--foreground)/0.85)]">/pitch</code>, <code className="text-[hsl(var(--foreground)/0.85)]">/apply</code>, Typeform, Airtable, Google Forms, DocSend, or Tally and filters to firms you can pitch directly.
                      </p>
                    </div>
                    <button type="button" onClick={() => setOnlyWithPitchForm(!onlyWithPitchForm)}
                      className={`relative w-10 h-6 rounded-full shrink-0 ml-3 transition-colors ${onlyWithPitchForm ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${onlyWithPitchForm ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-[hsl(var(--border))]">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Only Investors That Accept Global Founders</p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                        Reads each investor&apos;s site copy and skips funds that clearly only back founders from their own
                        country/region. Everything else (global &amp; unstated) is kept and tagged on the lead.
                      </p>
                    </div>
                    <button type="button" data-testid="switch-global-founders" onClick={() => setOnlyGlobalFounders(!onlyGlobalFounders)}
                      className={`relative w-10 h-6 rounded-full shrink-0 ml-3 transition-colors ${onlyGlobalFounders ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${onlyGlobalFounders ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-[hsl(var(--border))]">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Check Emails via DNS MX + SMTP (No AI)</p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                        Verifies domain MX servers and runs an SMTP <code className="text-[hsl(var(--foreground)/0.85)]">RCPT TO</code> check (with catch-all detection &amp; safe MX fallback).
                      </p>
                    </div>
                    <button type="button" onClick={() => setVerifySmtp(!verifySmtp)}
                      className={`relative w-10 h-6 rounded-full shrink-0 ml-3 transition-colors ${verifySmtp ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${verifySmtp ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-[hsl(var(--border))]">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">Smart Email Pattern Fallback</p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                        If a partner email is not published on the firm&apos;s site, tests/derives{" "}
                        <code className="text-[hsl(var(--foreground)/0.85)]">first.last@firm.com</code> when the domain has active MX mail servers.
                      </p>
                    </div>
                    <button type="button" onClick={() => setIncludeEmailPatterns(!includeEmailPatterns)}
                      className={`relative w-10 h-6 rounded-full shrink-0 ml-3 transition-colors ${includeEmailPatterns ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${includeEmailPatterns ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-[hsl(var(--border))]">
                    <div>
                      <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                        Optional AI Profile Enrichment{" "}
                        <span className={`ml-1.5 px-1.5 py-0.5 rounded text-[10px] ${aiConfigured ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))]" : "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"}`}>
                          {aiConfigured ? "API Key Active" : "Not Needed / Off"}
                        </span>
                      </p>
                      <p className="text-xs text-[hsl(var(--muted-foreground))] mt-0.5">
                        All scraping, pitch-form detection, and email checks work 100% without AI. Enable only if you want AI-rewritten thesis summaries.
                      </p>
                    </div>
                    <button type="button" onClick={() => setAiEnrich(!aiEnrich)}
                      className={`relative w-10 h-6 rounded-full shrink-0 ml-3 transition-colors ${aiEnrich ? "bg-green-500" : "bg-[hsl(var(--muted))]"}`}>
                      <span className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-transform ${aiEnrich ? "translate-x-5" : "translate-x-1"}`} />
                    </button>
                  </div>
                </>
              )}

              <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg px-3 py-2.5 text-xs text-blue-300 leading-relaxed">
                <strong>Automatic Website & Team Email Discovery</strong> — resolves firm websites, scans <code className="text-blue-200">/team</code>, <code className="text-blue-200">/partners</code> & <code className="text-blue-200">/contact</code> pages, prioritizes person-matching &amp; pitch emails, and checks MX records via DNS.
              </div>
            </div>

            <div className={card}>
              <h3 className="text-xs font-semibold text-[hsl(var(--muted-foreground))] uppercase tracking-wider mb-3">Launch Summary</h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-y-3 gap-x-4 text-sm">
                {[
                  ["Source", SOURCE_OPTIONS.find((s) => s.id === sourceType)?.title ?? sourceType],
                  ["Target", targetVolume.toLocaleString()],
                  [
                    "Keywords / Lists",
                    sourceType === "nfx_signal" && selectedNfxSlugs.length
                      ? `${selectedNfxSlugs.length} lists`
                      : sourceType === "all"
                        ? [
                            niches.length ? `${niches.length} investor sectors` : "",
                            businessNiches.length ? `${businessNiches.length} business niches` : "",
                            selectedInvestorTypes.length ? `${selectedInvestorTypes.length} investor types` : "",
                          ].filter(Boolean).join(" · ") || "—"
                        : (niches.length || roles.length || firmUrls.length || selectedInvestorTypes.length),
                  ],
                  ["Locations", allSelectedCities.length ? `${allSelectedCities.length} cities` : "Global"],
                  ["Platforms", effectivePlatformsForLaunch().join(" + ")],
                  ...(sourceType === "google_maps"
                    ? [["Max Reviews", maxReviews === 0 ? "No limit" : `≤ ${maxReviews}`]]
                    : [
                        ["Investor Types", selectedInvestorTypes.length ? selectedInvestorTypes.slice(0, 3).join(", ") + (selectedInvestorTypes.length > 3 ? ` +${selectedInvestorTypes.length - 3}` : "") : "Any"],
                        ["Global Founders", onlyGlobalFounders ? "Only global-accepting" : "Keep all (tagged)"],
                        ["Email Check", verifySmtp ? "DNS MX + SMTP (No AI)" : "DNS MX Only (No AI)"],
                        ["Pitch Form Filter", onlyWithPitchForm ? "Only investors with Pitch Us" : "All investors"],
                        ["Email Patterns", includeEmailPatterns ? "Enabled" : "Strict Scraped Only"],
                      ]),
                  ...(sourceType === "all" && maxReviews !== 40
                    ? [["Max Reviews", maxReviews === 0 ? "No limit" : `≤ ${maxReviews}`]]
                    : []),
                ].map(([label, value]) => (
                  <div key={label as string}>
                    <p className="text-[hsl(var(--muted-foreground))] text-xs">{label}</p>
                    <p className="text-[hsl(var(--foreground))] font-semibold truncate">{value}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex gap-3">
              <button type="button" onClick={() => setStep(2)} className="flex-1 py-2.5 bg-[hsl(var(--muted))] hover:bg-[hsl(var(--muted))] text-[hsl(var(--foreground)/0.85)] font-medium rounded-lg text-sm border border-[hsl(var(--border))] transition">Back</button>
              <button type="button" data-testid="btn-launch" onClick={launch} disabled={launching}
                className="flex-1 py-2.5 bg-[hsl(var(--primary))] hover:opacity-90 text-[hsl(var(--foreground))] font-semibold rounded-lg text-sm transition disabled:opacity-50 disabled:cursor-not-allowed">
                {launching ? "Launching…" : "🚀 Launch Scrape"}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
