import { runInvestorSiteEngine } from "./investor-site-processor.js";
import type { SessionState } from "./shared-session.js";

export {
  deriveFirmName,
  extractTeamMembers,
  looksLikeJunkPhrase,
  nicheQueryVariants,
  type ParsedTeamMember,
} from "./investor-parsers.js";

export interface WebInvestorConfig {
  sessionId: number;
  userId: number;
  niches: string[];
  stages: string[];
  investorTypes?: string[];
  cities: string[];
  cityCountryMap: Record<string, string>;
  /** Optional explicit firm websites to enrich alongside discovery. */
  firmUrls?: string[];
  targetVolume: number;
  includeEmailPatterns: boolean;
  onlyWithPitchForm: boolean;
  onlyGlobalFounders?: boolean;
  verifySmtp: boolean;
  aiEnrich?: boolean;
  /** Shared across sources when running an "All Sources" session. */
  sharedState?: SessionState;
  sharedGlobalSeen?: Set<string>;
  /** Sites already claimed by another crawler in the same all-sources run. */
  sharedClaimedOrigins?: Set<string>;
  initialLeadsCount?: number;
  initialEmailCount?: number;
  /** false = don't mark the session finished (another source still runs). */
  finalize?: boolean;
}

/**
 * Web investor discovery — thin wrapper over the unified HTTP investor site
 * engine. Runs discovery queries, directory mining, site crawling, typed
 * classification, email verification and firm-level dedupe.
 */
export async function runWebInvestorScrape(config: WebInvestorConfig): Promise<void> {
  return runInvestorSiteEngine({
    sessionId: config.sessionId,
    userId: config.userId,
    sourceType: "web_investors",
    niches: config.niches,
    stages: config.stages,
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
    initialLeadsCount: config.initialLeadsCount,
    initialEmailCount: config.initialEmailCount,
    finalize: config.finalize,
  });
}
