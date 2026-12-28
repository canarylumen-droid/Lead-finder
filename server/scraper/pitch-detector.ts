import * as cheerio from "cheerio";
import { fetchPage } from "./email-finder.js";

export interface PitchFormResult {
  hasPitchForm: boolean;
  pitchFormUrl: string | null;
  formKind: string | null;
}

const FORM_PROVIDER_PATTERNS: Array<{ pattern: RegExp; kind: string }> = [
  { pattern: /typeform\.com/i, kind: "Typeform" },
  { pattern: /airtable\.com\/(?:app|shr|pag)/i, kind: "Airtable Form" },
  { pattern: /docs\.google\.com\/forms|forms\.gle/i, kind: "Google Form" },
  { pattern: /tally\.so/i, kind: "Tally Form" },
  { pattern: /jotform\.com/i, kind: "Jotform" },
  { pattern: /paperform\.co/i, kind: "Paperform" },
  { pattern: /fillout\.com/i, kind: "Fillout" },
  { pattern: /hsforms\.com|hubspot\.com\/meetings/i, kind: "HubSpot Form" },
  { pattern: /docsend\.com/i, kind: "DocSend" },
];

const STRONG_PITCH_TEXT_OR_URL =
  /\b(pitch(\s*us)?|submit(\s*(a|your))?\s*(pitch|deck)|send(\s*us)?(\s*your)?\s*(pitch|deck)|apply(\s*now|\s*for\s*funding|\s*to\s*raise)?|founder\s*(form|application|portal)|get\s*funded|raise\s*capital)\b/i;

const PITCH_PATH_CANDIDATES = [
  "/pitch",
  "/pitch-us",
  "/submit",
  "/submit-deck",
  "/apply",
  "/founders",
  "/contact",
];

function resolveAbsolute(href: string, baseUrl: string): string | null {
  try {
    const u = new URL(href, baseUrl);
    if (!u.protocol.startsWith("http")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function hasRealFormElement($: cheerio.CheerioAPI): boolean {
  let found = false;
  $("form").each((_, form) => {
    const $form = $(form);
    const inputs = $form.find("input:not([type='hidden']):not([type='search']), textarea, select").length;
    const text = $form.text().toLowerCase();
    const action = ($form.attr("action") || "").toLowerCase();
    // Ignore newsletter/search mini-bars (1 input); look for multi-field or pitch/contact forms
    if (inputs >= 2 || /pitch|deck|startup|company|linkedin|founder|message|funding/.test(text + " " + action)) {
      found = true;
    }
  });
  return found;
}

export function inspectHtmlForPitchForm(
  html: string,
  pageUrl: string,
): { score: number; url: string; kind: string } | null {
  const $ = cheerio.load(html);
  const candidates: Array<{ score: number; url: string; kind: string }> = [];

  // 1. Check embedded iframes for Typeform / Airtable / Google Forms / Tally / HubSpot
  $("iframe[src]").each((_, el) => {
    const src = $(el).attr("src") || "";
    const abs = resolveAbsolute(src, pageUrl);
    if (!abs) return;
    for (const fp of FORM_PROVIDER_PATTERNS) {
      if (fp.pattern.test(abs)) {
        candidates.push({ score: 120, url: abs, kind: fp.kind });
      }
    }
  });

  // 2. Check all links for external form providers or "Pitch Us" / "Submit Deck" / "Apply"
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") || "";
    const text = $(el).text().replace(/\s+/g, " ").trim();
    const abs = resolveAbsolute(href, pageUrl);
    if (!abs) return;

    for (const fp of FORM_PROVIDER_PATTERNS) {
      if (fp.pattern.test(abs)) {
        const bonus = STRONG_PITCH_TEXT_OR_URL.test(text) ? 20 : 0;
        candidates.push({ score: 110 + bonus, url: abs, kind: fp.kind });
      }
    }

    if (STRONG_PITCH_TEXT_OR_URL.test(text) || STRONG_PITCH_TEXT_OR_URL.test(abs)) {
      candidates.push({ score: 95, url: abs, kind: "Website Pitch Page" });
    }
  });

  // 3. Check native HTML <form> on pitch/apply/contact pages
  if (hasRealFormElement($)) {
    const isPitchPath = /\/(pitch|submit|apply|founder)/i.test(pageUrl);
    candidates.push({
      score: isPitchPath ? 105 : 70,
      url: pageUrl,
      kind: isPitchPath ? "Website Pitch Form" : "Website Contact Form",
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

export async function detectPitchFormForSite(
  origin: string,
  alreadyFetchedPages?: Array<{ url: string; html: string | null }>,
  opts: { probeMissing?: boolean } = {},
): Promise<PitchFormResult> {
  const bestCandidates: Array<{ score: number; url: string; kind: string }> = [];
  const fetchedSet = new Set<string>();

  if (alreadyFetchedPages) {
    for (const p of alreadyFetchedPages) {
      fetchedSet.add(p.url.replace(/\/$/, ""));
      if (!p.html) continue;
      const hit = inspectHtmlForPitchForm(p.html, p.url);
      if (hit) bestCandidates.push(hit);
    }
  }

  // If no strong pitch form (>=95) found yet, probe dedicated pitch/apply paths.
  // Callers that do not require pitch-form filtering can skip these extra
  // network probes and rely on the pages already fetched from the homepage.
  const hasStrong = bestCandidates.some((c) => c.score >= 95);
  if (!hasStrong && opts.probeMissing !== false) {
    const missingPaths = PITCH_PATH_CANDIDATES
      .map((p) => `${origin}${p}`)
      .filter((u) => !fetchedSet.has(u.replace(/\/$/, "")));

    const extraResults = await Promise.allSettled(
      missingPaths.map(async (u) => ({ url: u, html: await fetchPage(u, 3800) })),
    );

    for (const res of extraResults) {
      if (res.status !== "fulfilled" || !res.value.html) continue;
      const hit = inspectHtmlForPitchForm(res.value.html, res.value.url);
      if (hit) bestCandidates.push(hit);
    }
  }

  if (bestCandidates.length === 0) {
    return { hasPitchForm: false, pitchFormUrl: null, formKind: null };
  }

  bestCandidates.sort((a, b) => b.score - a.score);
  const top = bestCandidates[0];
  return {
    hasPitchForm: true,
    pitchFormUrl: top.url,
    formKind: top.kind,
  };
}
