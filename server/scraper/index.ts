import type { SourceType } from "../../shared/schema.js";
import { runScrapeSession as runGoogleMapsScrape } from "./google-maps-scraper.js";
import { runNfxSignalScrape } from "./nfx-signal-scraper.js";
import { runLinkedinXrayScrape } from "./linkedin-xray-scraper.js";
import { runVcWebsiteScrape } from "./vc-website-scraper.js";
import { runWebInvestorScrape } from "./web-investor-scraper.js";
import { cancelledSessions, pausedSessions } from "./shared-session.js";

export { cancelledSessions, pausedSessions };

export interface UnifiedScrapeConfig {
  sessionId: number;
  userId: number;
  sourceType: SourceType;
  niches: string[];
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
  verifySmtp?: boolean;
  aiEnrich?: boolean;
}

export async function dispatchScrapeSession(config: UnifiedScrapeConfig): Promise<void> {
  switch (config.sourceType) {
    case "web_investors":
      return runWebInvestorScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        stages: config.stages ?? [],
        investorTypes: config.investorTypes ?? [],
        cities: config.cities,
        cityCountryMap: config.cityCountryMap,
        targetVolume: config.targetVolume,
        includeEmailPatterns: config.includeEmailPatterns ?? false,
        onlyWithPitchForm: config.onlyWithPitchForm ?? false,
        verifySmtp: config.verifySmtp ?? true,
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
        verifySmtp: config.verifySmtp ?? true,
        aiEnrich: config.aiEnrich ?? false,
      });

    case "google_maps":
    default:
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
}
