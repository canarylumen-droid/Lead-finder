import type { SourceType } from "../../shared/schema.js";

export const INVESTOR_PLATFORMS = ["web", "linkedin", "twitter"] as const;
export const ALL_PLATFORMS = ["web", "linkedin", "twitter", "google_maps"] as const;

/**
 * Resolve the requested platform list for a source type. Explicit selections
 * are honored; when nothing is supplied we fall back to the source's natural
 * platform(s).
 */
export function resolvePlatforms(
  sourceType: SourceType,
  requested?: string[] | null,
): string[] {
  const valid = new Set<string>(ALL_PLATFORMS);
  const picked = Array.from(
    new Set((requested ?? []).map((p) => String(p).toLowerCase()).filter((p) => valid.has(p))),
  );
  if (picked.length > 0) return picked;

  switch (sourceType) {
    case "all":
      return ["web", "linkedin", "twitter"];
    case "linkedin_xray":
      return ["linkedin"];
    case "twitter_xray":
      return ["twitter"];
    case "google_maps":
      return ["google_maps"];
    case "nfx_signal":
    case "vc_websites":
    case "web_investors":
    default:
      return ["web"];
  }
}

/**
 * Make sure the primary platform implied by the source type is part of the
 * run. E.g. a LinkedIn source with platforms ["web","twitter"] still performs
 * LinkedIn discovery (plus web + X in parallel).
 */
export function withPrimaryPlatform(sourceType: SourceType, platforms: string[]): string[] {
  const out = [...platforms];
  switch (sourceType) {
    case "linkedin_xray":
      if (!out.includes("linkedin")) out.unshift("linkedin");
      break;
    case "twitter_xray":
      if (!out.includes("twitter")) out.unshift("twitter");
      break;
    case "web_investors":
    case "vc_websites":
    case "nfx_signal":
      if (!out.includes("web")) out.unshift("web");
      break;
    default:
      break;
  }
  return Array.from(new Set(out));
}

/** Effective platforms for a session: resolved + primary guaranteed. */
export function effectivePlatforms(
  sourceType: SourceType,
  requested?: string[] | null,
): string[] {
  return withPrimaryPlatform(sourceType, resolvePlatforms(sourceType, requested));
}
