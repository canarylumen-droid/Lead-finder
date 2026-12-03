import {
  cancelledSessions,
  loadGlobalSeen,
  finalizeSession,
  type SessionState,
} from "./shared-session.js";
import { runScrapeSession } from "./google-maps-scraper.js";
import { runWebInvestorScrape } from "./web-investor-scraper.js";
import { runVcWebsiteScrape } from "./vc-website-scraper.js";
import { runNfxSignalScrape } from "./nfx-signal-scraper.js";
import { runLinkedinXrayScrape } from "./linkedin-xray-scraper.js";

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
}

export async function runAllSourcesScrape(config: AllSourcesConfig): Promise<void> {
  const { sessionId, userId, targetVolume } = config;
  const state: SessionState = { leadsCount: 0, emailCount: 0, startTime: Date.now() };
  const globalSeen = await loadGlobalSeen(userId);

  const niches = config.niches ?? [];
  const stages = config.stages ?? [];
  const roles = config.roles ?? [];
  const investorTypes = config.investorTypes ?? [];
  const nfxListSlugs = config.nfxListSlugs ?? [];
  const firmUrls = config.firmUrls ?? [];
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

  // Local businesses (Google Maps) — only when business niches + cities given
  if (businessNiches.length > 0 && config.cities.length > 0) {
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

  if (investorInput) {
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
        }),
    });
  }

  if (investorInput || firmUrls.length > 0) {
    steps.push({
      name: "vc_websites",
      run: () =>
        runVcWebsiteScrape({
          ...common,
          niches,
          investorTypes,
          cities: config.cities,
          cityCountryMap: config.cityCountryMap,
          firmUrls,
        }),
    });
  }

  if (investorInput || nfxListSlugs.length > 0) {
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

  if (investorInput || roles.length > 0) {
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

  if (steps.length === 0) {
    await finalizeSession(sessionId, state, "Nothing to scrape — add a niche, investor type or business niche");
    return;
  }

  console.log(
    `[all-sources] session=${sessionId} | steps=${steps.map((s) => s.name).join(" → ")} | target=${targetVolume}`,
  );

  let succeeded = 0;
  const errors: string[] = [];

  for (const step of steps) {
    if (cancelledSessions.has(sessionId)) break;
    if (state.leadsCount >= targetVolume) {
      console.log(`[all-sources] session=${sessionId} | target volume reached (${state.leadsCount}), stopping`);
      break;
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
  }

  // Only report failure when every single source failed; otherwise log and finish.
  const fatal = succeeded === 0 && errors.length > 0 ? errors.join("; ") : undefined;
  if (errors.length > 0 && !fatal) {
    console.error(`[all-sources] session=${sessionId} partial errors:`, errors.join("; "));
  }

  await finalizeSession(sessionId, state, fatal);
  console.log(`[all-sources] session=${sessionId} completed | leads=${state.leadsCount} | emails=${state.emailCount}`);
}
