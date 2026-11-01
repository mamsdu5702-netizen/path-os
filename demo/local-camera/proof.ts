/**
 * Build a HemoProof from a local demo-grade pulse template.
 * The gate is the in-tab SimulatedLivingGate (not ARTEK, not opposable).
 */
import { hemoProofFromCapture, PATH_OS_GATE_ACTION } from "../../hemo-core";
import { randomId } from "../../core/hash";
import type { HemoProof } from "../../core/types";
import type { ActionSealPayload } from "../../ports/contracts";
import { SimulatedLivingGate } from "../simulatedGate";
import type { OwnerMatch, PulseTemplate } from "./localPulse";

export function pulseProof(
  gate: SimulatedLivingGate,
  input: {
    principalId: string;
    ownerMatch: OwnerMatch;
    probe: PulseTemplate;
  },
): HemoProof {
  const seal: ActionSealPayload = {
    action: PATH_OS_GATE_ACTION,
    action_seal_ms: Date.now(),
    action_nonce: gate.draw(),
    pulse_confidence: 0.97,
    entropy_salt: randomId(16),
    liveness_verified: true,
    fusion_score: 0.82,
    fusion_hash: "0".repeat(64),
    fusion_nonce: randomId(8),
    fusion_streams: [{ key: "rppg", score: Math.min(1, input.probe.snr / 4), weight: 1, available: true }],
    bpm: Math.round(input.probe.bpm),
    hrv: 0,
    kernel_hash: "0".repeat(64),
    audit_event_hash: "0".repeat(64),
  };
  return hemoProofFromCapture({
    principalId: input.principalId,
    deviceClass: "computer",
    channel: "rppg_frontal",
    enrolledChannel: "rppg_frontal",
    ownerMatch: { verdict: input.ownerMatch.verdict, score: input.ownerMatch.score },
    seal,
  });
}
