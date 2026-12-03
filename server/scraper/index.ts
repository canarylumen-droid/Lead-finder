import type { SourceType } from "../../shared/schema.js";
import { runScrapeSession as runGoogleMapsScrape } from "./google-maps-scraper.js";
import { runNfxSignalScrape } from "./nfx-signal-scraper.js";
import { runLinkedinXrayScrape } from "./linkedin-xray-scraper.js";
import { runVcWebsiteScrape } from "./vc-website-scraper.js";
import { runWebInvestorScrape } from "./web-investor-scraper.js";
import { runAllSourcesScrape } from "./all-sources.js";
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
}

export async function dispatchScrapeSession(config: UnifiedScrapeConfig): Promise<void> {
  switch (config.sourceType) {
    case "all":
      return runAllSourcesScrape({
        sessionId: config.sessionId,
        userId: config.userId,
        niches: config.niches,
        businessNiches: config.businessNiches,
        stages: config.stages,
        roles: config.roles,
        investorTypes: config.investorTypes,
        nfxListSlugs: config.nfxListSlugs,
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
      });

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
        onlyGlobalFounders: config.onlyGlobalFounders ?? false,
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
