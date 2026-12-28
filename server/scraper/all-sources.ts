import {
  cancelledSessions,
  loadGlobalSeen,
  finalizeSession,
  type SessionState,
} from "./shared-session.js";
import { runScrapeSession } from "./google-maps-scraper.js";
import { runWebInvestorScrape } from "./web-investor-scraper.js";
import { runNfxSignalScrape } from "./nfx-signal-scraper.js";
import { runLinkedinXrayScrape } from "./linkedin-xray-scraper.js";
import { runTwitterXrayScrape } from "./twitter-xray-scraper.js";
import pLimit from "p-limit";

const STEP_CONCURRENCY = Math.max(6, Number(process.env.ALL_SOURCES_CONCURRENCY || 8));

/**
 * "All Sources" run-everything session.
 *
 * Runs every enabled source sequentially against ONE shared session, ONE shared
 * lead counter and ONE shared dedupe set, so:
 *  - the session is only marked completed once, at the very end
 *  - the target volume is a budget for the whole run (not per source)
 *  - the same lead found by two sources is only stored once
 */
export interface AllSourcesConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  businessNiches?: string[];
  stages?: string[];
  roles?: string[];
  investorTypes?: string[];
  nfxListSlugs?: string[];
  firmUrls?: string[];
  /** Run the NFX signal source even without explicit list slugs (platform routing). */
  runNfxSignal?: boolean;
  cities: string[];
  countries: string[];
  cityCountryMap: Record<string, string>;
  maxReviews: number;
  targetVolume: number;
  includePhone: boolean;
  includeEmailPatterns?: boolean;
  onlyWithPitchForm?: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp?: boolean;
  aiEnrich?: boolean;
  platforms?: string[];
  /** Rows already inserted into the session before this run (preloaded CSV). */
  initialLeadsCount?: number;
  initialEmailCount?: number;
}

export async function runAllSourcesScrape(config: AllSourcesConfig): Promise<void> {
  const { sessionId, userId, targetVolume } = config;
  const state: SessionState = {
    leadsCount: config.initialLeadsCount ?? 0,
    emailCount: config.initialEmailCount ?? 0,
    startTime: Date.now(),
  };
  const globalSeen = await loadGlobalSeen(userId);

  const niches = config.niches ?? [];
  const stages = config.stages ?? [];
  const roles = config.roles ?? [];
  const investorTypes = config.investorTypes ?? [];
  const nfxListSlugs = config.nfxListSlugs ?? [];
  const firmUrls = config.firmUrls ?? [];
  const platforms = (config.platforms && config.platforms.length > 0) ? config.platforms : ["web","linkedin","twitter","google_maps"];
  const wantsWeb = platforms.includes("web");
  const wantsLinkedin = platforms.includes("linkedin");
  const wantsTwitter = platforms.includes("twitter");
  const wantsGoogleMaps = platforms.includes("google_maps");
  const businessNiches = config.businessNiches ?? [];

  const common = {
    sessionId,
    userId,
    targetVolume,
    includeEmailPatterns: config.includeEmailPatterns ?? false,
    onlyWithPitchForm: config.onlyWithPitchForm ?? false,
    onlyGlobalFounders: config.onlyGlobalFounders ?? false,
    verifySmtp: config.verifySmtp ?? true,
    aiEnrich: config.aiEnrich ?? false,
    sharedState: state,
    sharedGlobalSeen: globalSeen,
    finalize: false,
  };

  const steps: Array<{ name: string; run: () => Promise<void> }> = [];

  // Sites already claimed by one Web crawler in this run (prevents the web
  // investor search and the VC website crawler from crawling the same domain
  // twice in parallel).
  const claimedOrigins = new Set<string>();

  // Local businesses (Google Maps) — only when business niches + cities given
  if (wantsGoogleMaps && businessNiches.length > 0 && config.cities.length > 0) {
    steps.push({
      name: "google_maps",
      run: () =>
        runScrapeSession({
          sessionId,
          userId,
          niches: businessNiches,
          cities: config.cities,
          cityCountryMap: config.cityCountryMap,
          maxReviews: config.maxReviews,
          targetVolume,
          includePhone: config.includePhone,
          sharedState: state,
          sharedGlobalSeen: globalSeen,
          finalize: false,
        }),
    });
  }

  const investorInput = niches.length > 0 || stages.length > 0 || investorTypes.length > 0;

  // Unified web + directory + explicit-firm-URL engine (one crawl, shared
  // claim set so the same domain is never processed twice in this run).
  if (wantsWeb && (investorInput || firmUrls.length > 0)) {
    steps.push({
      name: "web_investors",
      run: () =>
        runWebInvestorScrape({
          ...common,
          niches,
          stages,
          investorTypes,
          cities: config.cities,
          cityCountryMap: config.cityCountryMap,
          firmUrls,
          sharedClaimedOrigins: claimedOrigins,
        }),
    });
  }

  if (wantsWeb && (nfxListSlugs.length > 0 || config.runNfxSignal)) {
    steps.push({
      name: "nfx_signal",
      run: () =>
        runNfxSignalScrape({
          ...common,
          niches,
          stages,
          investorTypes,
          nfxListSlugs,
          cities: config.cities,
          countries: config.countries,
        }),
    });
  }

  if (wantsLinkedin && (investorInput || roles.length > 0)) {
    steps.push({
      name: "linkedin_xray",
      run: () =>
        runLinkedinXrayScrape({
          ...common,
          niches,
          roles,
          investorTypes,
          cities: config.cities,
          cityCountryMap: config.cityCountryMap,
        }),
    });
  }

  if (wantsTwitter && (investorInput || roles.length > 0)) {
    steps.push({
      name: "twitter_xray",
      run: () =>
        runTwitterXrayScrape({
          ...common,
          niches,
          roles,
          investorTypes,
          cities: config.cities,
          cityCountryMap: config.cityCountryMap,
        }),
    });
  }

  if (steps.length === 0) {
    await finalizeSession(sessionId, state, "Nothing to scrape — add a niche, investor type or business niche");
    return;
  }

  console.log(
    `[all-sources] session=${sessionId} | steps=${steps.map((s) => s.name).join(" → ")} | target=${targetVolume}`,
  );

  let succeeded = 0;
  const errors: string[] = [];
  const stepLimit = pLimit(STEP_CONCURRENCY);

  // Run sources in PARALLEL against the shared session/state/dedupe set so
  // the whole run finishes as fast as the slowest active source instead of
  // the sum of all of them. Each step is error-isolated.
  await Promise.all(
    steps.map((step) =>
      stepLimit(async () => {
        if (cancelledSessions.has(sessionId)) return;
        if (state.leadsCount >= targetVolume) {
          console.log(`[all-sources] session=${sessionId} | target volume reached (${state.leadsCount}), skipping ${step.name}`);
          return;
        }
        console.log(`[all-sources] session=${sessionId} → ${step.name} (leads so far: ${state.leadsCount})`);
        try {
          await step.run();
          succeeded++;
        } catch (err: any) {
          const msg = `${step.name}: ${err?.message ?? err}`;
          errors.push(msg);
          console.error(`[all-sources] session=${sessionId} step failed —`, msg);
        }
      }),
    ),
  );

  // Only report failure when every single source failed; otherwise log and finish.
  const fatal = succeeded === 0 && errors.length > 0 ? errors.join("; ") : undefined;
  if (errors.length > 0 && !fatal) {
    console.error(`[all-sources] session=${sessionId} partial errors:`, errors.join("; "));
  }

  await finalizeSession(sessionId, state, fatal);
  console.log(`[all-sources] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
}
