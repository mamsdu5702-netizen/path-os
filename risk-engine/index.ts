/**
 * PATH-OS risk engine — scoring + politiques d'actions critiques.
 *
 * Encapsule l'existant sans le réécrire :
 *  - `evaluateAgentRequest` (UPoL AgentGateway) pour la voie monétaire ;
 *  - `ShadowGateSidecar` / `globalShadowSwarm` pour l'état du circuit ;
 *  - passerelle distante optionnelle (`fe2lag-agent-gateway`) dont la décision
 *    ne peut qu'escalader ; si elle est configurée et injoignable → critique.
 *
 * Le moteur ne décide jamais « autorisé » : il classe. Seul HEMO autorise.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { AgentBond, AgentGatewayDecision, AgentGatewayRequest } from "../ports/contracts";
import { DEFAULT_SHADOW_CONFIG, evaluateAgentRequest, globalShadowSwarm } from "../ports/shadow";
import { maxRisk, type AgentEvent, type PolicyPack, type PolicyRule, type RiskDecision, type RiskLevel } from "../core/types";
import { BASELINE_PACK, UNCLASSIFIED_LEVEL } from "./baselinePolicy";
import { DEFAULT_DRIFT_CONFIG, DriftMonitor, type DriftConfig } from "./drift";

export { BASELINE_PACK } from "./baselinePolicy";
export { DriftMonitor, DEFAULT_DRIFT_CONFIG, type DriftConfig, type DriftSignal } from "./drift";

export type RemoteGatewayPort = (req: AgentGatewayRequest) => Promise<AgentGatewayDecision>;

export interface RiskContext {
  entrySealFresh?: boolean;
  bond?: AgentBond;
}

export interface RiskEngineConfig {
  /** Packs additionnels par tenant (MOCorp). Le socle est toujours ajouté. */
  packsFor?: (tenantId: string) => PolicyPack[] | Promise<PolicyPack[]>;
  remoteGateway?: RemoteGatewayPort;
  drift?: Partial<DriftConfig>;
}

const SCORE: Record<RiskLevel, number> = { low: 0.1, elevated: 0.5, critical: 0.9 };

const globCache = new Map<string, RegExp>();
function globToRegExp(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    re = new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
    globCache.set(glob, re);
  }
  return re;
}

function ruleMatches(rule: PolicyRule, e: AgentEvent): boolean {
  if (rule.match.kinds && !rule.match.kinds.includes(e.kind)) return false;
  if (rule.match.minAmountUsd != null && !((e.amountUsd ?? -Infinity) >= rule.match.minAmountUsd)) return false;
  return globToRegExp(rule.match.action).test(e.action);
}

export function classify(
  event: AgentEvent,
  packs: PolicyPack[],
): { level: RiskLevel; matchedRuleIds: string[]; classified: boolean } {
  let level: RiskLevel = "low";
  let classified = false;
  const matchedRuleIds: string[] = [];
  for (const pack of packs) {
    for (const rule of pack.rules) {
      if (!ruleMatches(rule, event)) continue;
      matchedRuleIds.push(rule.id);
      level = maxRisk(level, rule.level);
      if (!rule.escalationOnly) classified = true;
    }
  }
  return { level, matchedRuleIds, classified };
}

export interface RiskEngine {
  assess(event: AgentEvent, ctx?: RiskContext): Promise<RiskDecision>;
  /** Ferme le circuit d'un agent — réservé au flux de levée de confinement. */
  resetCircuit(agentId: string): void;
}

export function createRiskEngine(config: RiskEngineConfig = {}): RiskEngine {
  const monitor = new DriftMonitor({ ...DEFAULT_DRIFT_CONFIG, ...config.drift });

  return {
    resetCircuit(agentId) {
      globalShadowSwarm.sidecarFor(agentId).resetCircuit();
    },

    async assess(event, ctx = {}) {
      const tenantPacks = (await config.packsFor?.(event.tenantId)) ?? [];
      const packs = [BASELINE_PACK, ...tenantPacks];
      const reasons: string[] = [];

      const c = classify(event, packs);
      let level = c.level;
      if (!c.classified) {
        level = maxRisk(level, UNCLASSIFIED_LEVEL);
        reasons.push("UNCLASSIFIED_ACTION");
      }
      if (event.kind === "physical_command") {
        level = "critical"; // plancher codé en dur, indépendant des packs
        reasons.push("PHYSICAL_COMMAND");
      }
      if (event.riskHint) level = maxRisk(level, event.riskHint);

      let driftTripped = false;
      const sidecar = globalShadowSwarm.sidecarFor(event.agentId);
      const drift = monitor.observe(event, level);
      if (drift.tripped) {
        sidecar.trip(event.atMs);
        driftTripped = true;
        reasons.push(...drift.anomalies);
      }

      const circuit = sidecar.getCircuitState(event.atMs);
      if (circuit !== "closed") {
        level = "critical";
        reasons.push(`CIRCUIT_${circuit.toUpperCase()}`);
      }

      let tier: RiskDecision["tier"] | null = null;
      if (event.amountUsd !== undefined) {
        const req: AgentGatewayRequest = {
          agentId: event.agentId,
          principalId: event.principalId,
          action: event.action,
          amountUsd: event.amountUsd,
          payloadHash: event.payloadHash,
          requestedAtMs: event.atMs,
        };
        const local = evaluateAgentRequest(req, { entrySealFresh: ctx.entrySealFresh ?? false, bond: ctx.bond });
        tier = local.tier;
        if (!local.allowed) {
          level = "critical";
          reasons.push(`UPOL_${local.reason ?? "DENIED"}`);
        }
        if (config.remoteGateway) {
          try {
            const remote = await config.remoteGateway(req);
            if (!remote.allowed) {
              level = "critical";
              reasons.push(`REMOTE_${remote.reason ?? "DENIED"}`);
            }
          } catch {
            level = "critical";
            reasons.push("REMOTE_GATEWAY_UNAVAILABLE");
          }
        }
      }

      const hot = DEFAULT_SHADOW_CONFIG.hotThresholdUsd;
      const amountPressure = event.amountUsd ? Math.min(1, event.amountUsd / hot) * 0.09 : 0;

      return {
        level,
        score: Math.min(0.99, SCORE[level] + amountPressure),
        requiresHuman: level === "critical",
        tier: level === "critical" ? "hot_biometric" : (tier ?? (level === "elevated" ? "warm_delegate" : "shadow_async")),
        circuit,
        reasons,
        matchedRuleIds: c.matchedRuleIds,
        driftTripped,
      };
    },
  };
}
