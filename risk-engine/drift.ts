/**
 * Détecteur de dérive (flux C — monitoring continu).
 *
 * Généralise le Shadow Gate : au lieu du seul v_norm / USD, on surveille le
 * débit, le coût unitaire et les rafales de tentatives critiques par agent.
 * Déterministe, borné en mémoire, sans modèle : le triage de volume ne
 * dépend d'aucun second agent IA qui pourrait lui-même être compromis.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { AgentEvent, RiskLevel } from "../core/types";

export interface DriftConfig {
  windowMs: number;
  burstWindowMs: number;
  maxEventsPerBurstWindow: number;
  maxCriticalAttemptsPerWindow: number;
  /** Coût > facteur × moyenne glissante → anomalie. */
  costSpikeFactor: number;
  minSamplesForCost: number;
}

export const DEFAULT_DRIFT_CONFIG: DriftConfig = {
  windowMs: 5 * 60_000,
  burstWindowMs: 10_000,
  maxEventsPerBurstWindow: 60,
  /** Deux passes (challenge + preuve) par action critique légitime. */
  maxCriticalAttemptsPerWindow: 20,
  costSpikeFactor: 5,
  minSamplesForCost: 5,
};

export interface DriftSignal {
  tripped: boolean;
  anomalies: string[];
}

interface Sample {
  atMs: number;
  costUsd?: number;
  level: RiskLevel;
}

export class DriftMonitor {
  private readonly samples = new Map<string, Sample[]>();

  constructor(private readonly config: DriftConfig = DEFAULT_DRIFT_CONFIG) {}

  observe(event: AgentEvent, level: RiskLevel): DriftSignal {
    const key = `${event.tenantId}:${event.agentId}`;
    const now = event.atMs;
    const win = (this.samples.get(key) ?? []).filter((s) => now - s.atMs <= this.config.windowMs);

    const anomalies: string[] = [];

    const priorCosts = win.map((s) => s.costUsd).filter((c): c is number => c != null && c > 0);
    if (event.costUsd != null && priorCosts.length >= this.config.minSamplesForCost) {
      const mean = priorCosts.reduce((a, b) => a + b, 0) / priorCosts.length;
      if (mean > 0 && event.costUsd > mean * this.config.costSpikeFactor) anomalies.push("DRIFT_COST_SPIKE");
    }

    win.push({ atMs: now, costUsd: event.costUsd, level });
    this.samples.set(key, win);

    const burst = win.filter((s) => now - s.atMs <= this.config.burstWindowMs).length;
    if (burst > this.config.maxEventsPerBurstWindow) anomalies.push("DRIFT_RATE_BURST");

    const criticals = win.filter((s) => s.level === "critical").length;
    if (criticals > this.config.maxCriticalAttemptsPerWindow) anomalies.push("DRIFT_CRITICAL_ATTEMPTS");

    return { tripped: anomalies.length > 0, anomalies };
  }
}
