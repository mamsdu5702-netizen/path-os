/**
 * PATH-OS containment — bloquer, suspendre, geler, escalader.
 *
 * Asymétrie volontaire : RESTREINDRE ne demande jamais de preuve ; LEVER un
 * confinement est une action critique (passe par le control plane, qui exige
 * HEMO — voir `controlPlane.releaseAgent`).
 *
 * TODO(durable-containment): l'état est en mémoire ; un redémarrage lève les
 * blocages. Brancher un `ContainmentStore` durable avant exploitation.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { SessionPhase } from "../ports/contracts";
import type { ContainmentAction, ContainmentKind } from "../core/types";

export type ContainmentState = "active" | "suspended" | "blocked" | "frozen_physical";

export interface ContainmentStatus {
  state: ContainmentState;
  kind?: ContainmentKind;
  reason?: string;
  untilMs?: number;
}

export interface Containment {
  apply(action: ContainmentAction): void;
  status(tenantId: string, agentId: string, nowMs?: number): ContainmentStatus;
  /** Appelé uniquement par le flux d'autorisation critique. */
  release(tenantId: string, agentId: string, nowMs?: number): ContainmentAction | null;
  /** Alertes en attente de validation humaine (escalade). */
  alerts(tenantId: string): ContainmentAction[];
}

const key = (t: string, a: string) => `${t}:${a}`;

export function createContainment(opts: { onAction?: (a: ContainmentAction) => void } = {}): Containment {
  const states = new Map<string, ContainmentAction>();
  const escalations = new Map<string, ContainmentAction[]>();

  return {
    apply(action) {
      const k = key(action.tenantId, action.agentId);
      if (action.kind === "escalate_human") {
        escalations.set(action.tenantId, [...(escalations.get(action.tenantId) ?? []), action].slice(-200));
      } else if (action.kind === "block" || action.kind === "suspend" || action.kind === "freeze_physical") {
        const cur = states.get(k);
        // Ne jamais remplacer un blocage dur par un confinement plus léger.
        if (!(cur?.kind === "block" && action.kind !== "block")) states.set(k, action);
      }
      // circuit_open : état porté par le Shadow Gate, tracé ici pour l'audit.
      opts.onAction?.(action);
    },

    status(tenantId, agentId, nowMs = Date.now()) {
      const a = states.get(key(tenantId, agentId));
      if (!a) return { state: "active" };
      if (a.untilMs != null && nowMs >= a.untilMs) {
        states.delete(key(tenantId, agentId));
        return { state: "active" };
      }
      const state: ContainmentState =
        a.kind === "block" ? "blocked" : a.kind === "freeze_physical" ? "frozen_physical" : "suspended";
      return { state, kind: a.kind, reason: a.reason, untilMs: a.untilMs };
    },

    release(tenantId, agentId, nowMs = Date.now()) {
      if (!states.delete(key(tenantId, agentId))) return null;
      const action: ContainmentAction = {
        kind: "release",
        tenantId,
        agentId,
        reason: "HUMAN_AUTHORIZED_RELEASE",
        atMs: nowMs,
        source: "operator",
      };
      opts.onAction?.(action);
      return action;
    },

    alerts: (tenantId) => escalations.get(tenantId) ?? [],
  };
}

/**
 * Session Continuity Lock → confinement : si la session OS est « killed »
 * (propriétaire absent / pouls différent), les agents du principal sont
 * suspendus. Pure : l'appelant applique les actions.
 */
export function containmentFromSessionPhase(input: {
  phase: SessionPhase;
  tenantId: string;
  agentIds: string[];
  nowMs?: number;
  suspendMs?: number;
}): ContainmentAction[] {
  if (input.phase !== "killed") return [];
  const atMs = input.nowMs ?? Date.now();
  return input.agentIds.map((agentId) => ({
    kind: "suspend" as const,
    tenantId: input.tenantId,
    agentId,
    reason: "SESSION_CONTINUITY_KILLED",
    atMs,
    untilMs: atMs + (input.suspendMs ?? 15 * 60_000),
    source: "session" as const,
  }));
}
