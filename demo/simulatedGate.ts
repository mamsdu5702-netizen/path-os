/**
 * Passerelle HEMO SIMULÉE — réservée à la page de démonstration /path-os.
 *
 * Elle reproduit le CONTRAT de Living Gate (nonce tiré par le « serveur » et
 * consommé une fois à l'émission ; jeton lié à un scope et consommé une fois à
 * la vérification) mais ne parle à aucun backend et ne capture aucune
 * biométrie. Les jetons qu'elle émet n'ont AUCUNE valeur hors de cette page.
 *
 * Production: your LivingGatePort. This class is for tests only.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { ActionSealPayload } from "../ports/contracts";
import type { GateClaims, LivingGatePort } from "../authorization";
import { randomId } from "../core/hash";
import type { HemoProof } from "../core/types";
import { PATH_OS_GATE_ACTION } from "../hemo-core";

export class SimulatedLivingGate implements LivingGatePort {
  private challenges = new Set<string>();
  private tokens = new Map<string, GateClaims>();
  private consumed = new Set<string>();

  /** Défi « serveur » (équivalent path-living-gate-challenge). */
  draw(): string {
    const nonce = randomId(16);
    this.challenges.add(nonce);
    return nonce;
  }

  async issueLive({ action, vaultId, seal }: Parameters<LivingGatePort["issueLive"]>[0]) {
    if (!this.challenges.delete(seal.action_nonce)) return { ok: false, error: "CHALLENGE_UNKNOWN_EXPIRED_OR_USED" };
    const claims: GateClaims = {
      action,
      vault_id: vaultId,
      issued_at_ms: Date.now(),
      expires_at_ms: Date.now() + 60_000,
      demo: false,
    };
    const token = `sim.${randomId(24)}`;
    this.tokens.set(token, claims);
    return { ok: true, token, production: true, demo: false, claims };
  }

  async verify(token: string, { expectedAction, expectedVaultId }: { expectedAction: string; expectedVaultId: string }) {
    const claims = this.tokens.get(token);
    if (!claims) return { ok: false, error: "BAD_SIGNATURE" };
    if (this.consumed.has(token)) return { ok: false, error: "REPLAY" };
    if (claims.action !== expectedAction) return { ok: false, error: "ACTION_MISMATCH" };
    if (claims.vault_id !== expectedVaultId) return { ok: false, error: "VAULT_MISMATCH" };
    this.consumed.add(token);
    return { ok: true, gate: "ALLOW", production: true, demo: false, claims, remaining_ms: 5_000 };
  }
}

/** Mesures d'une « capture » simulée — ce que la caméra fournirait. */
export interface SimulatedCapture {
  principalId: string;
  /** Verdict de correspondance avec le propriétaire enrôlé. */
  ownerVerdict?: HemoProof["ownerMatch"]["verdict"];
  deviceClass?: HemoProof["deviceClass"];
  channel?: HemoProof["channel"];
  enrolledChannel?: HemoProof["enrolledChannel"];
  pulseConfidence?: number;
}

/** Fabrique une preuve à partir d'une capture simulée, avec un défi frais. */
export function simulatedProof(gate: SimulatedLivingGate, c: SimulatedCapture): HemoProof {
  const channel = c.channel ?? "rppg_frontal";
  const seal: ActionSealPayload = {
    action: PATH_OS_GATE_ACTION,
    action_seal_ms: Date.now(),
    action_nonce: gate.draw(),
    pulse_confidence: c.pulseConfidence ?? 0.97,
    entropy_salt: randomId(16),
    liveness_verified: true,
    fusion_score: 0.82,
    fusion_hash: "0".repeat(64),
    fusion_nonce: randomId(8),
    fusion_streams: [{ key: "rppg", score: 0.9, weight: 1, available: true }],
    bpm: 66,
    hrv: 42,
    kernel_hash: "0".repeat(64),
    audit_event_hash: "0".repeat(64),
  };
  return {
    principalId: c.principalId,
    deviceClass: c.deviceClass ?? "computer",
    channel,
    enrolledChannel: c.enrolledChannel ?? channel,
    ownerMatch: { verdict: c.ownerVerdict ?? "unlock", score: c.ownerVerdict && c.ownerVerdict !== "unlock" ? 0.2 : 0.84 },
    seal,
  };
}
