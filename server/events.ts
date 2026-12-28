import { EventEmitter } from "events";

export interface SessionUpdateEvent {
  sessionId: number;
  leadsCount: number;
  emailCount: number;
  status: "running" | "completed" | "failed" | "paused";
  leadsPerMinute?: number;
  etaMinutes?: number;
  startTime?: number;
}

class ScraperEventBus extends EventEmitter {}
export const scraperEvents = new ScraperEventBus();
scraperEvents.setMaxListeners(500);
