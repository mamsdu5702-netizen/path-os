/**
 * Helpers de test PATH-OS.
 *
 * `FakeLivingGateServer` reproduit le contrat serveur de Living Gate :
 *  - le nonce est tiré par le serveur et consommé une seule fois à l'émission ;
 *  - le jeton est lié à un scope (vault_id) et consommé une seule fois à la vérification.
 * Les tests vérifient que PATH-OS réagit correctement à ce contrat ; ils ne
 * prétendent pas tester le serveur réel (cf. supabase/functions/path-living-gate-*).
 */
import { vi } from "vitest";
import type { ActionSealPayload } from "../ports/contracts";
import { createAuthorizationService, type GateClaims, type LivingGatePort } from "@path-os/authorization";
import { createLedger, InMemoryLedgerStore, type LedgerAnchor, type LedgerStore } from "@path-os/audit-ledger";
import { createContainment } from "@path-os/containment";
import { createControlPlane, type ControlPlaneDeps } from "@path-os/control-plane";
import { randomId } from "@path-os/core/hash";
import type { ActRequest, HemoProof, ModelCandidate, PolicyPack } from "@path-os/core";
import { createHemoCore } from "@path-os/hemo-core";
import { createObservability } from "@path-os/observability";
import { createRiskEngine, type DriftConfig } from "@path-os/risk-engine";
import { createRoutingEngine } from "@path-os/routing-engine";

export class FakeLivingGateServer implements LivingGatePort {
  private challenges = new Set<string>();
  private tokens = new Map<string, GateClaims>();
  private consumed = new Set<string>();
  issueCalls = 0;
  demo = false;
  /** Simule un serveur qui renverrait un scope différent de celui demandé. */
  forceVaultId: string | null = null;

  /** Défi tiré par le « serveur » (équivalent path-living-gate-challenge). */
  draw(): string {
    const n = randomId(16);
    this.challenges.add(n);
    return n;
  }

  async issueLive({ action, vaultId, seal }: Parameters<LivingGatePort["issueLive"]>[0]) {
    this.issueCalls++;
    if (!this.challenges.delete(seal.action_nonce)) return { ok: false, error: "CHALLENGE_UNKNOWN_EXPIRED_OR_USED" };
    const claims: GateClaims = {
      action,
      vault_id: this.forceVaultId ?? vaultId,
      issued_at_ms: Date.now(),
      expires_at_ms: Date.now() + 60_000,
      demo: this.demo,
    };
    const token = `tok.${randomId(24)}`;
    this.tokens.set(token, claims);
    return { ok: true, token, production: !this.demo, demo: this.demo, claims };
  }

  async verify(token: string, { expectedAction, expectedVaultId }: { expectedAction: string; expectedVaultId: string }) {
    const claims = this.tokens.get(token);
    if (!claims) return { ok: false, error: "BAD_SIGNATURE" };
    if (this.consumed.has(token)) return { ok: false, error: "REPLAY" };
    if (claims.action !== expectedAction) return { ok: false, error: "ACTION_MISMATCH" };
    if (claims.vault_id !== expectedVaultId && !this.forceVaultId) return { ok: false, error: "VAULT_MISMATCH" };
    this.consumed.add(token);
    return { ok: true, gate: "ALLOW", production: !claims.demo, demo: claims.demo, claims, remaining_ms: 5_000 };
  }
}

export function makeSeal(nonce: string, o: Partial<ActionSealPayload> = {}): ActionSealPayload {
  return {
    action: "living_gate.generic",
    action_seal_ms: Date.now(),
    action_nonce: nonce,
    pulse_confidence: 0.97,
    entropy_salt: "s".repeat(32),
    liveness_verified: true,
    fusion_score: 0.82,
    fusion_hash: "f".repeat(64),
    fusion_nonce: "n".repeat(16),
    fusion_streams: [{ key: "rppg", score: 0.9, weight: 1, available: true }],
    bpm: 66,
    hrv: 42,
    kernel_hash: "k".repeat(64),
    audit_event_hash: "a".repeat(64),
    ...o,
  };
}

export function makeProof(
  server: FakeLivingGateServer,
  o: Partial<Omit<HemoProof, "seal">> & { seal?: Partial<ActionSealPayload> } = {},
): HemoProof {
  const { seal, ...rest } = o;
  return {
    principalId: "alice",
    deviceClass: "computer",
    channel: "rppg_frontal",
    enrolledChannel: "rppg_frontal",
    ownerMatch: { verdict: "unlock", score: 0.8 },
    seal: makeSeal(server.draw(), seal),
    ...rest,
  };
}

export const uid = (p = "t") => `${p}-${randomId(5)}`;

export const CANDIDATES: ModelCandidate[] = [
  { id: "eu-small", provider: "a", costPer1kTokensUsd: 0.1, p50LatencyMs: 300, quality: 0.7, processingRegions: ["eu"], maxRiskLevel: "elevated", complianceTags: ["aiact.gpai"] },
  { id: "eu-large", provider: "b", costPer1kTokensUsd: 0.6, p50LatencyMs: 900, quality: 0.95, processingRegions: ["eu"], maxRiskLevel: "critical", complianceTags: ["aiact.gpai"] },
  { id: "us-cheap", provider: "c", costPer1kTokensUsd: 0.02, p50LatencyMs: 200, quality: 0.6, processingRegions: ["us"], maxRiskLevel: "critical", complianceTags: [] },
];

export interface Harness {
  cp: ReturnType<typeof createControlPlane>;
  server: FakeLivingGateServer;
  executor: ReturnType<typeof vi.fn>;
  ledger: ReturnType<typeof createLedger>;
  containment: ReturnType<typeof createContainment>;
  observability: ReturnType<typeof createObservability>;
  anchor: { ok: boolean; calls: number } & LedgerAnchor;
  tenantId: string;
  clock: { offsetMs: number };
  req: (o?: Partial<ActRequest>) => ActRequest;
}

export function harness(
  opts: {
    packs?: PolicyPack[];
    drift?: Partial<DriftConfig>;
    store?: LedgerStore;
    anchorOk?: boolean;
    deps?: Partial<ControlPlaneDeps>;
  } = {},
): Harness {
  const server = new FakeLivingGateServer();
  const executor = vi.fn(async () => ({ done: true }));
  const clock = { offsetMs: 0 };
  const anchor = {
    ok: opts.anchorOk ?? true,
    calls: 0,
    async anchor() {
      anchor.calls++;
      return { ok: anchor.ok, reference: anchor.ok ? "seal" : undefined };
    },
  };
  const ledger = createLedger({ store: opts.store ?? new InMemoryLedgerStore(), anchor });
  const containment = createContainment();
  const observability = createObservability();
  const tenantId = uid("tenant");
  const agentId = uid("agent");

  const cp = createControlPlane({
    observability,
    risk: createRiskEngine({ packsFor: () => opts.packs ?? [], drift: opts.drift }),
    routing: createRoutingEngine(),
    candidates: CANDIDATES,
    hemo: createHemoCore(),
    authorization: createAuthorizationService(server),
    ledger,
    containment,
    executor,
    now: () => Date.now() + clock.offsetMs,
    ...opts.deps,
  });

  return {
    cp, server, executor, ledger, containment, observability, anchor, tenantId, clock,
    req: (o = {}) => ({
      tenantId,
      agentId,
      principalId: "alice",
      action: "payments.transfer",
      payload: { to: "acct-1", amount: 10 },
      ...o,
    }),
  };
}

export async function kinds(h: Harness): Promise<string[]> {
  return (await h.ledger.list(h.tenantId)).map((r) => r.kind);
}
