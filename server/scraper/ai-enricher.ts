import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import { getSecretSetting } from "../settings.js";

export interface EnrichedInvestorFields {
  investorType?: string;
  stages?: string;
  sectors?: string;
  firmName?: string;
  roleTitle?: string;
  summary?: string;
}

let cachedGeminiKey: string | null | undefined;
let cachedOpenAIKey: string | null | undefined;
let cacheAt = 0;
const CACHE_MS = 30_000;

async function resolveKeys(): Promise<{ gemini: string | null; openai: string | null }> {
  const now = Date.now();
  if (cachedGeminiKey !== undefined && cachedOpenAIKey !== undefined && now - cacheAt < CACHE_MS) {
    return { gemini: cachedGeminiKey, openai: cachedOpenAIKey };
  }
  const gemini = await getSecretSetting("GEMINI_API_KEY", "GEMINI_API_KEY");
  const openai = await getSecretSetting("OPENAI_API_KEY", "OPENAI_API_KEY");
  cachedGeminiKey = gemini && !gemini.includes("your_gemini_api_key") ? gemini : null;
  cachedOpenAIKey = openai && !openai.includes("your_openai") ? openai : null;
  cacheAt = now;
  return { gemini: cachedGeminiKey, openai: cachedOpenAIKey };
}

function envConfigured(): boolean {
  const g = process.env.GEMINI_API_KEY?.trim();
  const o = process.env.OPENAI_API_KEY?.trim();
  return Boolean((g && !g.includes("your_gemini_api_key")) || (o && !o.includes("your_openai")));
}

export function isAiConfigured(): boolean {
  if (cachedGeminiKey || cachedOpenAIKey) return true;
  return envConfigured();
}

export async function isAiConfiguredAsync(): Promise<boolean> {
  const k = await resolveKeys();
  return Boolean(k.gemini || k.openai);
}

/**
 * Enrich a raw investor / LinkedIn profile snippet with structured fields.
 * Returns null if no AI API key is configured or on failure (never blocks scraping).
 */
export async function enrichLeadWithAI(input: {
  name: string;
  headline?: string | null;
  firmName?: string | null;
  bio?: string | null;
  sourceType: string;
}): Promise<EnrichedInvestorFields | null> {
  const { gemini: geminiKey, openai: openaiKey } = await resolveKeys();
  if (!geminiKey && !openaiKey) return null;

  const prompt = [
    `Extract structured B2B / investor metadata from this lead profile as strict JSON with keys:`,
    `investorType (e.g. "VC", "Angel", "Micro VC", "Family Office", "Accelerator", "Founder", "Executive"),`,
    `stages (comma-separated, e.g. "Pre-Seed, Seed, Series A"),`,
    `sectors (comma-separated, e.g. "AI, SaaS, Fintech"),`,
    `firmName (string or null),`,
    `roleTitle (string or null),`,
    `summary (1 short sentence under 18 words).`,
    `Return ONLY valid JSON, no markdown.`,
    `Name: ${input.name}`,
    `Source: ${input.sourceType}`,
    input.headline ? `Headline: ${input.headline}` : "",
    input.firmName ? `Firm: ${input.firmName}` : "",
    input.bio ? `Bio: ${input.bio.slice(0, 500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  try {
    let raw = "";
    if (geminiKey) {
      const genAI = new GoogleGenerativeAI(geminiKey);
      const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });
      const result = await Promise.race([
        model.generateContent(prompt),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("AI timeout")), 8_000)),
      ]);
      raw = result.response.text();
    } else if (openaiKey) {
      const client = new OpenAI({ apiKey: openaiKey });
      const res = await Promise.race([
        client.chat.completions.create({
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("AI timeout")), 8_000)),
      ]);
      raw = res.choices[0]?.message?.content ?? "";
    }

    const cleaned = raw.replace(/```json|```/gi, "").trim();
    const parsed = JSON.parse(cleaned) as EnrichedInvestorFields;
    return parsed;
  } catch {
    return null;
  }
}
