/**
 * Circuit breaker + monetary tiers for the control plane.
 * Thresholds are public policy. Pulse extraction is not in this tree.
 */
import type { AgentBond, AgentGatewayDecision, AgentGatewayRequest, CircuitState, TrustTier } from "./contracts";

export const DEFAULT_SHADOW_CONFIG = {
  maxDeviation: 0.22,
  windowMs: 5 * 60_000,
  hotThresholdUsd: 5_000,
  microThresholdUsd: 250,
};

class Sidecar {
  private circuit: CircuitState = "closed";
  private frozenUntilMs = 0;

  constructor(readonly agentId: string) {}

  getCircuitState(now = Date.now()): CircuitState {
    if (this.circuit === "open" && now >= this.frozenUntilMs) this.circuit = "half_open";
    return this.circuit;
  }

  trip(nowMs = Date.now()): CircuitState {
    this.circuit = "open";
    this.frozenUntilMs = nowMs + DEFAULT_SHADOW_CONFIG.windowMs;
    return this.circuit;
  }

  resolveTier(amountUsd: number, entrySealFresh: boolean, now = Date.now()): TrustTier {
    if (this.getCircuitState(now) === "open") return "hot_biometric";
    if (amountUsd >= DEFAULT_SHADOW_CONFIG.hotThresholdUsd) return "hot_biometric";
    if (amountUsd <= DEFAULT_SHADOW_CONFIG.microThresholdUsd) return "shadow_async";
    if (entrySealFresh) return "warm_delegate";
    return "hot_biometric";
  }

  resetCircuit(): void {
    this.circuit = "closed";
    this.frozenUntilMs = 0;
  }
}

class Swarm {
  private sidecars = new Map<string, Sidecar>();
  sidecarFor(agentId: string): Sidecar {
    let s = this.sidecars.get(agentId);
    if (!s) {
      s = new Sidecar(agentId);
      this.sidecars.set(agentId, s);
    }
    return s;
  }
}

export const globalShadowSwarm = new Swarm();

export function evaluateAgentRequest(
  req: AgentGatewayRequest,
  opts: { entrySealFresh: boolean; bond?: AgentBond; microSpentUsdInWindow?: number },
): AgentGatewayDecision {
  const shadow = globalShadowSwarm.sidecarFor(req.agentId);
  const circuit = shadow.getCircuitState(req.requestedAtMs);

  if (circuit === "open") {
    return { allowed: false, tier: "hot_biometric", executeAsync: false, reason: "CIRCUIT_BREAKER_OPEN", circuit };
  }
  if (opts.bond && opts.bond.principalId !== req.principalId) {
    return { allowed: false, tier: "hot_biometric", executeAsync: false, reason: "AGENT_BOND_MISMATCH", circuit };
  }
  const tier = shadow.resolveTier(req.amountUsd, opts.entrySealFresh, req.requestedAtMs);
  if (tier === "hot_biometric") {
    return {
      allowed: false,
      tier,
      executeAsync: false,
      reason: req.amountUsd >= DEFAULT_SHADOW_CONFIG.hotThresholdUsd ? "AMOUNT_HOT_TIER" : "HUMAN_SEAL_REQUIRED",
      circuit,
    };
  }
  if (tier === "warm_delegate" && opts.bond) {
    const spent = opts.microSpentUsdInWindow ?? 0;
    if (spent + req.amountUsd > opts.bond.microBudgetUsd) {
      return { allowed: false, tier: "hot_biometric", executeAsync: false, reason: "MICRO_BUDGET_EXCEEDED", circuit };
    }
  }
  return {
    allowed: true,
    tier,
    executeAsync: tier === "shadow_async",
    reason: tier === "shadow_async" ? "SHADOW_PASS" : "WARM_DELEGATE",
    circuit,
  };
}
