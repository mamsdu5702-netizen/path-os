/**
 * Public contracts — no extractor, no face template, no 2BIB.
 * Implementers supply camera + server nonces via LivingGatePort.
 */

export type ActionSealPayload = {
  action: string;
  action_seal_ms: number;
  action_nonce: string;
  pulse_confidence: number;
  entropy_salt: string;
  liveness_verified: boolean;
  fusion_score: number;
  fusion_hash: string;
  fusion_nonce: string;
  fusion_streams: Array<{ key: string; score: number; weight: number; available: boolean }>;
  bpm: number;
  hrv: number;
  kernel_hash?: string;
  kernel_D?: number;
  kernel_t?: number;
  kernel_V?: number;
  audit_event_hash?: string;
};

export type TrustTier = "shadow_async" | "warm_delegate" | "hot_biometric";
export type CircuitState = "closed" | "open" | "half_open";

export type AgentBond = {
  agentId: string;
  principalId: string;
  microBudgetUsd: number;
  windowMs: number;
  createdAtMs: number;
  bondHash: string;
};

export type AgentGatewayRequest = {
  agentId: string;
  principalId: string;
  action: string;
  amountUsd: number;
  payloadHash: string;
  requestedAtMs: number;
};

export type AgentGatewayDecision = {
  allowed: boolean;
  tier: TrustTier;
  executeAsync: boolean;
  humanChallengeUrl?: string;
  reason?: string;
  circuit: CircuitState;
};

export type RobotLockState =
  | "disarmed"
  | "arming"
  | "operational"
  | "reduced"
  | "safe_stop"
  | "revoked";

export type RobotCommand = {
  state: RobotLockState;
  speedScale: number;
  torqueEnabled: boolean;
  safeStop: boolean;
  emergencyStop: boolean;
  ownerPresent: boolean;
  msSinceOwnerProof: number;
  reason: string;
  at: number;
};

export type SafetyDecision = {
  zone: string;
  subject: string;
  distanceMm: number;
  separationMm: number;
  speedScale: number;
  stop: boolean;
  reason: string;
  at: number;
};

export type SessionPhase = "idle" | "grace" | "killed";
