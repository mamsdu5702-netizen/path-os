/**
 * HEMO Core — façade unique de la preuve pulsatile pour PATH-OS.
 *
 * Ce module fait un PRÉ-CONTRÔLE : il refuse tôt (et clairement) ce que le
 * serveur refuserait de toute façon. Il n'est jamais l'autorité :
 *  - le nonce est tiré par le serveur (path-living-gate-challenge) et
 *    consommé atomiquement par `path-living-gate-issue` ;
 *  - l'anti-rejeu du jeton est persistant (living_gate_consumed_tokens).
 * Aucun état anti-rejeu n'est tenu ici.
 *
 * Seuils : miroir de supabase/functions/_shared/fe2lagPulseSeal.ts.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { ActionSealPayload } from "../ports/contracts";
import {
  CHANNEL_FOR_DEVICE,
  type HemoChannel,
  type HemoDeviceClass,
  type HemoProof,
  type HemoVerified,
} from "../core/types";

export const HEMO_SEAL_MAX_AGE_MS = 60_000;
export const HEMO_MIN_PULSE_CONFIDENCE = 0.95;
export const HEMO_MIN_FUSION = 0.75;
export const HEMO_MIN_ENTROPY_SALT = 32;
/**
 * Action Living Gate utilisée par PATH-OS. Le scellé DOIT être produit avec
 * cette action : le serveur recalcule le kernel hash avec l'action de la
 * gate et rejette tout écart (KERNEL_HASH_MISMATCH).
 */
export const PATH_OS_GATE_ACTION = "living_gate.generic";

export type HemoRefusal =
  | "CHANNEL_MISMATCH"
  | "ENROLLED_CHANNEL_MISMATCH"
  | "PRINCIPAL_MISMATCH"
  | "OWNER_NOT_MATCHED"
  | "SEAL_ACTION_MISMATCH"
  | "SEAL_EXPIRED"
  | "LIVENESS_REQUIRED"
  | "PULSE_CONFIDENCE_LOW"
  | "FUSION_LOW"
  | "OPTICAL_EVIDENCE_MISSING"
  | "CHALLENGE_NONCE_MISSING"
  | "ENTROPY_SALT_SHORT";

export type HemoCheck = { ok: true; verified: HemoVerified } | { ok: false; reason: HemoRefusal };

const refuse = (reason: HemoRefusal): HemoCheck => ({ ok: false, reason });

export function verifyHemoProof(proof: HemoProof, intent: { principalId: string }, nowMs = Date.now()): HemoCheck {
  const expected = CHANNEL_FOR_DEVICE[proof.deviceClass];
  if (!expected || proof.channel !== expected) return refuse("CHANNEL_MISMATCH");
  if (proof.enrolledChannel !== proof.channel) return refuse("ENROLLED_CHANNEL_MISMATCH");
  if (proof.principalId !== intent.principalId) return refuse("PRINCIPAL_MISMATCH");
  if (proof.ownerMatch.verdict !== "unlock") return refuse("OWNER_NOT_MATCHED");

  const s = proof.seal;
  if (s.action !== (PATH_OS_GATE_ACTION as string)) return refuse("SEAL_ACTION_MISMATCH");
  const age = nowMs - s.action_seal_ms;
  if (!(age >= 0 && age <= HEMO_SEAL_MAX_AGE_MS)) return refuse("SEAL_EXPIRED");
  if (s.liveness_verified !== true) return refuse("LIVENESS_REQUIRED");
  if (!(s.pulse_confidence >= HEMO_MIN_PULSE_CONFIDENCE)) return refuse("PULSE_CONFIDENCE_LOW");
  if (!(s.fusion_score >= HEMO_MIN_FUSION)) return refuse("FUSION_LOW");
  if (typeof s.entropy_salt !== "string" || s.entropy_salt.length < HEMO_MIN_ENTROPY_SALT) return refuse("ENTROPY_SALT_SHORT");
  if (typeof s.action_nonce !== "string" || s.action_nonce.length < 16) return refuse("CHALLENGE_NONCE_MISSING");

  // Preuve optique utilisable obligatoire : un flux rPPG disponible et non nul.
  const optical = s.fusion_streams?.some((x) => x.key === "rppg" && x.available && x.score > 0);
  if (!optical) return refuse("OPTICAL_EVIDENCE_MISSING");

  return { ok: true, verified: { challengeNonce: s.action_nonce, channel: proof.channel } as HemoVerified };
}

/**
 * Builds a HemoProof. Owner matching is supplied by the integrator
 * (camera stack stays outside this package). Omit ownerMatch → no_owner.
 */
export function hemoProofFromCapture(input: {
  principalId: string;
  deviceClass: HemoDeviceClass;
  channel: HemoChannel;
  enrolledChannel: HemoChannel;
  ownerMatch?: HemoProof["ownerMatch"];
  seal: ActionSealPayload;
}): HemoProof {
  return {
    principalId: input.principalId,
    deviceClass: input.deviceClass,
    channel: input.channel,
    enrolledChannel: input.enrolledChannel,
    ownerMatch: input.ownerMatch ?? { verdict: "no_owner", score: 0 },
    seal: input.seal,
  };
}

export interface HemoCore {
  verify(proof: HemoProof, intent: { principalId: string }, nowMs?: number): HemoCheck;
  readonly gateAction: string;
  readonly sealMaxAgeMs: number;
  readonly channels: Record<HemoDeviceClass, HemoChannel>;
}

export function createHemoCore(): HemoCore {
  return {
    verify: verifyHemoProof,
    gateAction: PATH_OS_GATE_ACTION,
    sealMaxAgeMs: HEMO_SEAL_MAX_AGE_MS,
    channels: CHANNEL_FOR_DEVICE,
  };
}
