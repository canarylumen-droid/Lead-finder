import { runInvestorSiteEngine } from "./investor-site-processor.js";
import type { SessionState } from "./shared-session.js";

export {
  deriveFirmName,
  extractTeamMembers,
  looksLikeJunkPhrase,
  nicheQueryVariants,
  type ParsedTeamMember,
} from "./investor-parsers.js";

export interface VcWebsitesConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  investorTypes?: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  firmUrls: string[];
  targetVolume: number;
  includeEmailPatterns: boolean;
  onlyWithPitchForm: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp: boolean;
  aiEnrich: boolean;
  /** Shared across sources when running an "All Sources" session. */
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  /** Sites already claimed by another crawler in the same all-sources run. */
  sharedClaimedOrigins?: Set<string>;
  /** false = don't mark the session finished (another source still runs). */
  finalize?: boolean;
}

/**
 * VC website enrichment — thin wrapper over the unified HTTP investor site
 * engine. Processes explicit firm URLs first, then falls back to discovery.
 */
export async function runVcWebsiteScrape(config: VcWebsitesConfig): Promise<void> {
  return runInvestorSiteEngine({
    sessionId: config.sessionId,
    userId: config.userId,
    sourceType: "vc_websites",
    niches: config.niches,
    investorTypes: config.investorTypes ?? [],
    cities: config.cities,
    cityCountryMap: config.cityCountryMap,
    firmUrls: config.firmUrls ?? [],
    targetVolume: config.targetVolume,
    includeEmailPatterns: config.includeEmailPatterns,
    onlyWithPitchForm: config.onlyWithPitchForm,
    onlyGlobalFounders: config.onlyGlobalFounders,
    verifySmtp: config.verifySmtp,
    aiEnrich: config.aiEnrich,
    sharedState: config.sharedState,
    sharedGlobalSeen: config.sharedGlobalSeen,
    sharedClaimedOrigins: config.sharedClaimedOrigins,
    finalize: config.finalize,
  });
}
