import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getAppSetting, setAppSetting } from "./settings.js";

export const settingsRouter = Router();

const ALLOWED_KEYS = new Set(["GEMINI_API_KEY", "OPENAI_API_KEY"]);

function requireUser(req: Request, res: Response): number | null {
  const raw = req.headers["x-user-id"];
  const id = typeof raw === "string" ? parseInt(raw, 10) : NaN;
  if (isNaN(id)) { res.status(401).json({ message: "Unauthorized" }); return null; }
  return id;
}

function mask(v: string | null): string | null {
  if (!v) return null;
  if (v.length <= 8) return "••••••••";
  return v.slice(0, 4) + "••••••••" + v.slice(-4);
}

settingsRouter.get("/api/settings/keys", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const entries = await Promise.all([...ALLOWED_KEYS].map(async (key) => {
    const value = await getAppSetting(key);
    return [key, { configured: Boolean(value && value.trim()), masked: mask(value) }] as const;
  }));
  res.json({ keys: Object.fromEntries(entries) });
});

settingsRouter.put("/api/settings/keys", async (req: Request, res: Response) => {
  const userId = requireUser(req, res);
  if (!userId) return;
  const parsed = z.object({
    key: z.string(),
    value: z.string(),
  }).safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ message: parsed.error.issues[0].message });
  const { key, value } = parsed.data;
  if (!ALLOWED_KEYS.has(key)) return void res.status(400).json({ message: "Key not allowed" });
  await setAppSetting(key, value.trim());
  res.json({ ok: true, key, configured: Boolean(value.trim()), masked: mask(value.trim() || null) });
});
