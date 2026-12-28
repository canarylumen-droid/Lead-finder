import type { SourceType } from "../../shared/schema.js";
import { runScrapeSession as runGoogleMapsScrape } from "./google-maps-scraper.js";
import { runNfxSignalScrape } from "./nfx-signal-scraper.js";
import { runLinkedinXrayScrape } from "./linkedin-xray-scraper.js";
import { runTwitterXrayScrape } from "./twitter-xray-scraper.js";
import { runVcWebsiteScrape } from "./vc-website-scraper.js";
import { runWebInvestorScrape } from "./web-investor-scraper.js";
import { runAllSourcesScrape } from "./all-sources.js";
import { effectivePlatforms } from "./platforms.js";
import { cancelledSessions, pausedSessions, clearInMemoryLeadState } from "./shared-session.js";

export { cancelledSessions, pausedSessions, clearInMemoryLeadState };

export interface UnifiedScrapeConfig {
  sessionId: number;
  userId: number;
  sourceType: SourceType;
  niches: string[];
  businessNiches?: string[];
  cities: string[];
  countries: string[];
  cityCountryMap: Record<string, string>;
  maxReviews: number;
  targetVolume: number;
  includePhone: boolean;
  nfxListSlugs?: string[];
  firmUrls?: string[];
  stages?: string[];
  roles?: string[];
  investorTypes?: string[];
  includeEmailPatterns?: boolean;
  onlyWithPitchForm?: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp?: boolean;
  aiEnrich?: boolean;
  platforms?: string[];
  /** Leads already inserted into this session before dispatch (seed/preload). */
  initialLeadsCount?: number;
  initialEmailCount?: number;
}

function primaryPlatformFor(sourceType: SourceType): string {
  switch (sourceType) {
    case "linkedin_xray":
      return "linkedin";
    case "twitter_xray":
      return "twitter";
    default:
      return "web";
  }
}

export async function dispatchScrapeSession(config: UnifiedScrapeConfig): Promise<void> {
  // Local businesses (Google Maps) always go straight to the Maps scraper.
  if (config.sourceType === "google_maps") {
    return runGoogleMapsScrape({
      sessionId: config.sessionId,
      userId: config.userId,
      niches: config.niches,
      cities: config.cities,
      cityCountryMap: config.cityCountryMap,
      maxReviews: config.maxReviews,
      targetVolume: config.targetVolume,
      includePhone: config.includePhone,
    });
  }

  const sourceType = config.sourceType;
  // Resolve + persist the platforms actually chosen (primary platform always
  // included) so every selected platform really runs, in parallel.
  const platforms = effectivePlatforms(sourceType, config.platforms);
  const primaryPlatform = primaryPlatformFor(sourceType);
  const needsMultiSource =
    sourceType === "all" || platforms.some((p) => p !== primaryPlatform);

  if (needsMultiSource) {
    return runAllSourcesScrape({
      sessionId: config.sessionId,
      userId: config.userId,
      niches: config.niches,
      businessNiches: config.businessNiches,
      stages: config.stages,
      roles: config.roles,
      investorTypes: config.investorTypes,
      nfxListSlugs: config.nfxListSlugs,
      runNfxSignal: sourceType === "nfx_signal" ? true : undefined,
      firmUrls: config.firmUrls,
      cities: config.cities,
      countries: config.countries,
      cityCountryMap: config.cityCountryMap,
      maxReviews: config.maxReviews,
      targetVolume: config.targetVolume,
      includePhone: config.includePhone,
      includeEmailPatterns: config.includeEmailPatterns,
      onlyWithPitchForm: config.onlyWithPitchForm,
      onlyGlobalFounders: config.onlyGlobalFounders,
      verifySmtp: config.verifySmtp,
      aiEnrich: config.aiEnrich,
      platforms,
      initialLeadsCount: config.initialLeadsCount,
      initialEmailCount: config.initialEmailCount,
    });
  }

  switch (sourceType) {
    case "web_investors":
      return runWebInvestorScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        stages: config.stages ?? [],
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        firmUrls: config.firmUrls ?? [],
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    case "nfx_signal":
      return runNfxSignalScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        stages: config.stages ?? [],
        investorTypes: config.investorTypes ?? [],
        nfxListSlugs: config.nfxListSlugs ?? [],
        cities: config.cities,
        countries: config.countries,
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    case "linkedin_xray":
      return runLinkedinXrayScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        roles: config.roles ?? [],
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    case "twitter_xray":
      return runTwitterXrayScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        roles: config.roles ?? [],
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    case "vc_websites":
      return runVcWebsiteScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        firmUrls: config.firmUrls ?? [],
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    default:
      return runWebInvestorScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        stages: config.stages ?? [],
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        firmUrls: config.firmUrls ?? [],
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });
  }
}
