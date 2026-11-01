/**
 * PATH-OS routing engine.
 *
 * Phase 1 : sélection par coût / latence / qualité parmi les modèles qui
 * passent les filtres durs. Les filtres de conformité sont une interface
 * (`ComplianceFilter`) : résidence des données et plafond de risque sont
 * fournis ; les autres s'ajoutent sans toucher au moteur.
 *
 * Le routage hérite `requiresHuman` du risque et ne peut jamais le baisser :
 * choisir un modèle n'autorise rien.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { ModelCandidate, RiskDecision, RiskLevel, RoutingDecision, RoutingNeeds } from "../core/types";

export interface RoutingRequest {
  risk: RiskDecision;
  needs: RoutingNeeds;
}

/** Retourne les raisons d'exclusion ; tableau vide = candidat conforme. */
export type ComplianceFilter = (candidate: ModelCandidate, req: RoutingRequest) => string[];

const RISK_RANK: Record<RiskLevel, number> = { low: 0, elevated: 1, critical: 2 };

export const riskCeilingFilter: ComplianceFilter = (c, { risk }) =>
  RISK_RANK[c.maxRiskLevel] < RISK_RANK[risk.level] ? [`RISK_CEILING:${c.maxRiskLevel}<${risk.level}`] : [];

export const residencyFilter: ComplianceFilter = (c, { needs }) => {
  const allowed = needs.requiredResidency ?? (needs.dataRegion ? [needs.dataRegion] : null);
  if (!allowed) return [];
  const outside = c.processingRegions.filter((r) => !allowed.includes(r));
  return outside.length > 0 || c.processingRegions.length === 0 ? [`RESIDENCY:${outside.join(",") || "unknown"}`] : [];
};

export const complianceTagsFilter: ComplianceFilter = (c, { needs }) => {
  const missing = (needs.complianceTags ?? []).filter((t) => !c.complianceTags.includes(t));
  return missing.length ? [`MISSING_TAGS:${missing.join(",")}`] : [];
};

/**
 * TODO(compliance-ai-act): filtre « classe de risque AI Act » et exigences de
 * transparence GPAI (documentation fournisseur, journal d'incidents).
 * TODO(provenance): filtre de provenance du contexte (données de contexte
 * signées / non altérées) — nécessite un registre de provenance.
 */
export const DEFAULT_FILTERS: ComplianceFilter[] = [riskCeilingFilter, residencyFilter, complianceTagsFilter];

export interface RoutingEngine {
  select(req: RoutingRequest, candidates: ModelCandidate[]): RoutingDecision;
}

export interface RoutingWeights {
  cost: number;
  latency: number;
  quality: number;
}
export const DEFAULT_WEIGHTS: RoutingWeights = { cost: 0.35, latency: 0.25, quality: 0.4 };

export function createRoutingEngine(
  opts: { filters?: ComplianceFilter[]; weights?: RoutingWeights } = {},
): RoutingEngine {
  const filters = opts.filters ?? DEFAULT_FILTERS;
  const w = opts.weights ?? DEFAULT_WEIGHTS;

  return {
    select(req, candidates) {
      const excluded: RoutingDecision["excluded"] = [];
      const pool: ModelCandidate[] = [];

      for (const c of candidates) {
        const reasons = filters.flatMap((f) => f(c, req));
        const { needs } = req;
        if (needs.minQuality != null && c.quality < needs.minQuality) reasons.push("QUALITY_BELOW_MIN");
        if (needs.maxCostPer1kUsd != null && c.costPer1kTokensUsd > needs.maxCostPer1kUsd) reasons.push("COST_ABOVE_MAX");
        if (needs.maxLatencyMs != null && c.p50LatencyMs > needs.maxLatencyMs) reasons.push("LATENCY_ABOVE_MAX");
        if (reasons.length) excluded.push({ id: c.id, reasons });
        else pool.push(c);
      }

      if (pool.length === 0) {
        return {
          selected: null,
          ranked: [],
          excluded,
          requiresHuman: req.risk.requiresHuman,
          reason: "NO_COMPLIANT_MODEL",
        };
      }

      const maxCost = Math.max(...pool.map((c) => c.costPer1kTokensUsd)) || 1;
      const maxLat = Math.max(...pool.map((c) => c.p50LatencyMs)) || 1;
      const ranked = pool
        .map((c) => ({
          c,
          score:
            w.cost * (1 - c.costPer1kTokensUsd / maxCost) +
            w.latency * (1 - c.p50LatencyMs / maxLat) +
            w.quality * c.quality,
        }))
        .sort((a, b) => b.score - a.score || a.c.id.localeCompare(b.c.id));

      return {
        selected: ranked[0].c,
        ranked: ranked.map((r) => ({ id: r.c.id, score: +r.score.toFixed(4) })),
        excluded,
        requiresHuman: req.risk.requiresHuman,
        reason: "BEST_SCORE",
      };
    },
  };
}
