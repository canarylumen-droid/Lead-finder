import { db } from "../db.js";
import { leads, scrapeSessions, type InsertLead } from "../../shared/schema.js";
import { eq } from "drizzle-orm";
import { scraperEvents } from "../events.js";

export const cancelledSessions = new Set<number>();
export const pausedSessions = new Set<number>();

export interface SessionState {
  leadsCount: number;
  emailCount: number;
  startTime: number;
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, sleep(ms).then(() => fallback)]);
}

export function emitSessionUpdate(
  sessionId: number,
  state: SessionState,
  status: "running" | "completed" | "failed" | "paused",
): void {
  const elapsed = (Date.now() - state.startTime) / 60_000;
  const lpm = elapsed > 0.05 ? Math.round(state.leadsCount / elapsed) : 0;
  scraperEvents.emit("session_update", {
    sessionId,
    leadsCount: state.leadsCount,
    emailCount: state.emailCount,
    status,
    leadsPerMinute: lpm,
  });
}

export async function loadGlobalSeen(userId: number): Promise<Set<string>> {
  const existingRows = await db
    .select({ name: leads.name, city: leads.city, firmName: leads.firmName })
    .from(leads)
    .where(eq(leads.userId, userId))
    .catch(() => [] as Array<{ name: string; city: string; firmName: string | null }>);

  const seen = new Set<string>();
  for (const r of existingRows) {
    seen.add(`${r.name.toLowerCase()}|${r.city.toLowerCase()}`);
    if (r.firmName) {
      seen.add(`${r.name.toLowerCase()}|${r.firmName.toLowerCase()}`);
    }
  }
  return seen;
}

export async function insertLeadRecord(
  data: InsertLead,
  sessionId: number,
  state: SessionState,
  globalSeen: Set<string>,
): Promise<number | null> {
  const nameKey = `${data.name.toLowerCase()}|${data.city.toLowerCase()}`;
  const firmKey = data.firmName ? `${data.name.toLowerCase()}|${data.firmName.toLowerCase()}` : null;
  if (globalSeen.has(nameKey) || (firmKey && globalSeen.has(firmKey))) return null;

  let insertedId: number | null = null;
  try {
    const rows = await (db.insert(leads) as any)
      .values(data)
      .onConflictDoNothing()
      .returning({ id: leads.id });
    insertedId = rows[0]?.id ?? null;
  } catch {
    return null;
  }

  if (!insertedId) return null;
  globalSeen.add(nameKey);
  if (firmKey) globalSeen.add(firmKey);

  state.leadsCount++;
  if (data.email) state.emailCount++;

  await db
    .update(scrapeSessions)
    .set({ leadsCount: state.leadsCount, emailCount: state.emailCount })
    .where(eq(scrapeSessions.id, sessionId))
    .catch(() => {});

  emitSessionUpdate(sessionId, state, "running");
  return insertedId;
}

export async function updateLeadEmail(
  leadId: number,
  sessionId: number,
  state: SessionState,
  email: string,
  verified: boolean,
  emailSource: string,
  emailStatus?: string,
): Promise<void> {
  await db
    .update(leads)
    .set({
      email,
      emailVerified: verified ? 1 : 0,
      emailSource,
      emailStatus: emailStatus ?? (verified ? "mx_verified" : "unverified"),
    })
    .where(eq(leads.id, leadId))
    .catch(() => {});
  state.emailCount++;
  await db
    .update(scrapeSessions)
    .set({ emailCount: state.emailCount })
    .where(eq(scrapeSessions.id, sessionId))
    .catch(() => {});
  emitSessionUpdate(sessionId, state, "running");
}

export async function updateLeadPitchForm(
  leadId: number,
  pitchFormUrl: string,
): Promise<void> {
  await db
    .update(leads)
    .set({ hasPitchForm: 1, pitchFormUrl })
    .where(eq(leads.id, leadId))
    .catch(() => {});
}

export async function finalizeSession(
  sessionId: number,
  state: SessionState,
  error?: string,
): Promise<void> {
  const aborted = cancelledSessions.has(sessionId);
  const finalStatus = aborted || error ? "failed" : "completed";
  const finalError = aborted ? "Aborted by user" : error ?? null;

  await db
    .update(scrapeSessions)
    .set({
      status: finalStatus,
      leadsCount: state.leadsCount,
      emailCount: state.emailCount,
      errorMessage: finalError,
      completedAt: new Date(),
    })
    .where(eq(scrapeSessions.id, sessionId))
    .catch(() => {});

  cancelledSessions.delete(sessionId);
  pausedSessions.delete(sessionId);
  emitSessionUpdate(sessionId, state, finalStatus);
}

export async function waitIfPaused(sessionId: number, state: SessionState): Promise<boolean> {
  while (pausedSessions.has(sessionId) && !cancelledSessions.has(sessionId)) {
    emitSessionUpdate(sessionId, state, "paused");
    await sleep(2_000);
  }
  return cancelledSessions.has(sessionId);
}
