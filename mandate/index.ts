/**
 * PATH-Mandate — Continuous Mandate Binding.
 *
 * Lie un cadre signé (humain + HEMO) à toutes les actions suivantes d'un agent.
 * Ce n'est pas de l'observabilité : une sortie de cadre suspend l'agent.
 * Store is in-memory per process. Durable = your append-only table.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { canonicalJson, randomId, sha256Hex } from "../core/hash";
import type {
  ActRequest,
  HemoChannel,
  Mandate,
  MandateFrame,
  MandateRefusal,
  MandateStatus,
} from "../core/types";

export function matchActionGlob(glob: string, action: string): boolean {
  const re = new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  return re.test(action);
}

export function validateFrame(frame: MandateFrame, nowMs: number): MandateRefusal | null {
  if (!Array.isArray(frame.allowActions) || frame.allowActions.length < 1 || frame.allowActions.length > 64) {
    return "MANDATE_FRAME_INVALID";
  }
  if (!Array.isArray(frame.denyActions) || frame.denyActions.length > 64) return "MANDATE_FRAME_INVALID";
  if (frame.allowActions.some((g) => g === "*")) return "MANDATE_OPEN_STAR";
  if (!/^[a-f0-9]{64}$/.test(frame.purposeHash)) return "MANDATE_FRAME_INVALID";
  if (!(frame.expiresAtMs > nowMs)) return "MANDATE_EXPIRED";
  if (frame.maxAmountUsd != null && !(Number.isFinite(frame.maxAmountUsd) && frame.maxAmountUsd >= 0)) {
    return "MANDATE_FRAME_INVALID";
  }
  if (frame.maxCostUsd != null && !(Number.isFinite(frame.maxCostUsd) && frame.maxCostUsd >= 0)) {
    return "MANDATE_FRAME_INVALID";
  }
  return null;
}

export async function hashMandate(body: Omit<Mandate, "mandateHash">): Promise<string> {
  return sha256Hex(`pathos.mandate.v1|${canonicalJson(body)}`);
}

export type MandateCheck = { ok: true; mandate: Mandate } | { ok: false; reason: MandateRefusal };

export interface MandateStore {
  put(mandate: Mandate): Promise<void>;
  get(tenantId: string, mandateId: string): Promise<Mandate | null>;
  listActive(tenantId: string, agentId: string): Promise<Mandate[]>;
}

export class InMemoryMandateStore implements MandateStore {
  private readonly rows = new Map<string, Mandate>();
  private key(tenantId: string, mandateId: string) {
    return `${tenantId}:${mandateId}`;
  }
  async put(mandate: Mandate) {
    this.rows.set(this.key(mandate.tenantId, mandate.mandateId), mandate);
  }
  async get(tenantId: string, mandateId: string) {
    return this.rows.get(this.key(tenantId, mandateId)) ?? null;
  }
  async listActive(tenantId: string, agentId: string) {
    return [...this.rows.values()].filter(
      (m) => m.tenantId === tenantId && m.agentId === agentId && m.status === "active",
    );
  }
}

export interface IssueMandateInput {
  tenantId: string;
  agentId: string;
  principalId: string;
  frame: MandateFrame;
  prevMandateId?: string | null;
  hemo: { channel: HemoChannel; challengeNonceHash: string; ownerScore: number };
}

export interface MandateService {
  issue(input: IssueMandateInput, nowMs: number): Promise<{ ok: true; mandate: Mandate } | { ok: false; reason: MandateRefusal }>;
  revoke(tenantId: string, mandateId: string, nowMs: number): Promise<Mandate | null>;
  check(req: Pick<ActRequest, "tenantId" | "agentId" | "principalId" | "action" | "amountUsd" | "costUsd" | "dataRegion" | "dataClass" | "mandateId">, nowMs: number): Promise<MandateCheck>;
  recordUsage(tenantId: string, mandateId: string, amountUsd: number, costUsd: number): Promise<void>;
  get(tenantId: string, mandateId: string): Promise<Mandate | null>;
}

function statusOf(m: Mandate, nowMs: number): MandateStatus {
  if (m.status === "revoked") return "revoked";
  if (m.expiresAtMs <= nowMs) return "expired";
  return "active";
}

export function createMandateService(store: MandateStore = new InMemoryMandateStore()): MandateService {
  return {
    async issue(input, nowMs) {
      const bad = validateFrame(input.frame, nowMs);
      if (bad) return { ok: false, reason: bad };
      const draft: Omit<Mandate, "mandateHash"> = {
        mandateId: randomId(16),
        tenantId: input.tenantId,
        agentId: input.agentId,
        principalId: input.principalId,
        issuedAtMs: nowMs,
        expiresAtMs: input.frame.expiresAtMs,
        status: "active",
        frame: input.frame,
        prevMandateId: input.prevMandateId ?? null,
        spentAmountUsd: 0,
        spentCostUsd: 0,
        hemo: input.hemo,
      };
      const mandate: Mandate = { ...draft, mandateHash: await hashMandate(draft) };
      await store.put(mandate);
      return { ok: true, mandate };
    },

    async revoke(tenantId, mandateId, nowMs) {
      const m = await store.get(tenantId, mandateId);
      if (!m) return null;
      const next: Mandate = { ...m, status: "revoked", expiresAtMs: Math.min(m.expiresAtMs, nowMs) };
      await store.put(next);
      return next;
    },

    async get(tenantId, mandateId) {
      return store.get(tenantId, mandateId);
    },

    async recordUsage(tenantId, mandateId, amountUsd, costUsd) {
      const m = await store.get(tenantId, mandateId);
      if (!m) return;
      await store.put({
        ...m,
        spentAmountUsd: m.spentAmountUsd + amountUsd,
        spentCostUsd: m.spentCostUsd + costUsd,
      });
    },

    async check(req, nowMs) {
      if (!req.mandateId) return { ok: false, reason: "MANDATE_REQUIRED" };
      const m = await store.get(req.tenantId, req.mandateId);
      if (!m) return { ok: false, reason: "MANDATE_UNKNOWN" };
      const st = statusOf(m, nowMs);
      if (st === "revoked") return { ok: false, reason: "MANDATE_REVOKED" };
      if (st === "expired") return { ok: false, reason: "MANDATE_EXPIRED" };
      if (m.agentId !== req.agentId) return { ok: false, reason: "MANDATE_AGENT_MISMATCH" };
      if (m.principalId !== req.principalId) return { ok: false, reason: "MANDATE_PRINCIPAL_MISMATCH" };

      if (m.frame.denyActions.some((g) => matchActionGlob(g, req.action))) {
        return { ok: false, reason: "MANDATE_ACTION_DENIED" };
      }
      if (!m.frame.allowActions.some((g) => matchActionGlob(g, req.action))) {
        return { ok: false, reason: "MANDATE_ACTION_OUT_OF_SCOPE" };
      }

      const amount = req.amountUsd ?? 0;
      const cost = req.costUsd ?? 0;
      if (m.frame.maxAmountUsd != null && m.spentAmountUsd + amount > m.frame.maxAmountUsd) {
        return { ok: false, reason: "MANDATE_BUDGET_EXCEEDED" };
      }
      if (m.frame.maxCostUsd != null && m.spentCostUsd + cost > m.frame.maxCostUsd) {
        return { ok: false, reason: "MANDATE_COST_EXCEEDED" };
      }
      if (m.frame.dataRegion) {
        if (!req.dataRegion || req.dataRegion !== m.frame.dataRegion) return { ok: false, reason: "MANDATE_REGION_MISMATCH" };
      }
      if (m.frame.dataClasses?.length) {
        if (!req.dataClass || !m.frame.dataClasses.includes(req.dataClass)) return { ok: false, reason: "MANDATE_DATA_CLASS" };
      }
      return { ok: true, mandate: m };
    },
  };
}
