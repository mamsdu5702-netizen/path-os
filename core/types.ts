/**
 * PATH-OS core — contrats partagés par tous les paquets.
 *
 * Règle d'or : aucune action critique n'est exécutée sans preuve HEMO.
 * Les types ci-dessous encodent cette règle : `AuthzToken.production` est le
 * littéral `true` (une attestation démo ne peut pas être représentée) et
 * `HemoVerified` ne se fabrique que via `verifyHemoProof`.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { ActionSealPayload, CircuitState, RobotLockState, TrustTier } from "../ports/contracts";
export type { ActionSealPayload, CircuitState, RobotLockState, TrustTier };

// ── Risque ───────────────────────────────────────────────────────────────────

export type RiskLevel = "low" | "elevated" | "critical";

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, elevated: 1, critical: 2 };
export const maxRisk = (a: RiskLevel, b: RiskLevel): RiskLevel => (RISK_ORDER[a] >= RISK_ORDER[b] ? a : b);

// ── Événements agents (compatibles OpenTelemetry) ────────────────────────────

export type AgentEventKind = "trace" | "model_call" | "tool_call" | "intent" | "physical_command";

export interface OtelContext {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes?: Record<string, string | number | boolean>;
}

/** Jamais de payload brut : uniquement son empreinte. */
export interface AgentEvent {
  eventId: string;
  tenantId: string;
  agentId: string;
  principalId: string;
  kind: AgentEventKind;
  /** Format `domaine.objet.verbe`, minuscules — validé à l'entrée. */
  action: string;
  payloadHash: string;
  amountUsd?: number;
  costUsd?: number;
  latencyMs?: number;
  model?: string;
  dataRegion?: string;
  atMs: number;
  /** Ne peut qu'escalader le risque, jamais l'abaisser. */
  riskHint?: RiskLevel;
  otel?: OtelContext;
}

// ── Politiques ───────────────────────────────────────────────────────────────

export interface PolicyRule {
  id: string;
  description?: string;
  match: {
    /** Glob : `*` = n'importe quelle suite de caractères. */
    action: string;
    kinds?: AgentEventKind[];
    /** Déclenche si amountUsd >= minAmountUsd. */
    minAmountUsd?: number;
  };
  level: RiskLevel;
  /** Règle d'escalade pure : ne compte pas comme « action classifiée ». */
  escalationOnly?: boolean;
}

export interface PolicyPack {
  id: string;
  version: string;
  description: string;
  rules: PolicyRule[];
}

export interface RiskDecision {
  level: RiskLevel;
  /** 0..1, monotone avec le niveau. */
  score: number;
  requiresHuman: boolean;
  /** hot_biometric ⇔ critique. */
  tier: TrustTier;
  circuit: CircuitState;
  reasons: string[];
  matchedRuleIds: string[];
  driftTripped: boolean;
}

// ── HEMO (preuve pulsatile) ──────────────────────────────────────────────────

export type HemoDeviceClass = "phone" | "computer";
/** Un canal stable par classe d'appareil — jamais de comparaison cross-canal. */
export type HemoChannel = "apex_rear" | "rppg_frontal";
export const CHANNEL_FOR_DEVICE: Record<HemoDeviceClass, HemoChannel> = {
  phone: "apex_rear",
  computer: "rppg_frontal",
};

export interface HemoProof {
  principalId: string;
  deviceClass: HemoDeviceClass;
  /** Canal réellement capturé. */
  channel: HemoChannel;
  /** Canal sur lequel le propriétaire a été enrôlé. */
  enrolledChannel: HemoChannel;
  ownerMatch: {
    verdict: "unlock" | "reject" | "uncertain" | "no_owner" | "bad_probe";
    score: number;
  };
  /** Sceau Living Gate : le nonce `action_nonce` est tiré par le serveur. */
  seal: ActionSealPayload;
}

declare const verifiedBrand: unique symbol;
/** Résultat de `verifyHemoProof` — seul ticket accepté par l'autorisation. */
export type HemoVerified = {
  readonly [verifiedBrand]: true;
  challengeNonce: string;
  channel: HemoChannel;
};

// ── Autorisation ─────────────────────────────────────────────────────────────

export interface AuthzToken {
  token: string;
  tokenHash: string;
  gateAction: string;
  /** Liaison intention ↔ jeton (vault_id Living Gate). */
  scope: string;
  issuedAtMs: number;
  expiresAtMs: number;
  /** Littéral : une attestation démo est irreprésentable. */
  production: true;
}

// ── Audit ────────────────────────────────────────────────────────────────────

export type AuditKind =
  | "human_required"
  | "authorization_denied"
  | "authorization_granted"
  | "authorization_unanchored"
  | "executed"
  | "execution_failed"
  | "blocked"
  | "denied"
  | "physical_refused"
  | "containment"
  | "mandate_issued"
  | "mandate_rebind"
  | "mandate_revoked"
  | "mandate_violation";

export interface AuditRecord {
  seq: number;
  tenantId: string;
  prevHash: string;
  recordHash: string;
  atMs: number;
  kind: AuditKind;
  agentId: string;
  principalId: string;
  action: string;
  intentHash: string;
  riskLevel: RiskLevel;
  outcome: "ok" | "denied" | "failed" | "pending";
  reason?: string;
  hemo?: {
    channel: HemoChannel;
    challengeNonceHash: string;
    kernelHash?: string;
    auditEventHash?: string;
    pulseConfidence: number;
    ownerScore: number;
  };
  authz?: { tokenHash: string; expiresAtMs: number };
  routing?: { modelId: string; reason: string };
  containment?: { kind: ContainmentKind };
  mandate?: { mandateId: string; mandateHash: string };
}
/** Le ledger pose lui-même tenant, séquence, chaînage et horodatage. */
export type AuditDraft = Omit<AuditRecord, "tenantId" | "seq" | "prevHash" | "recordHash" | "atMs">;

// ── Routage ──────────────────────────────────────────────────────────────────

export interface RoutingNeeds {
  dataRegion?: string;
  /** Régions de traitement acceptées. */
  requiredResidency?: string[];
  minQuality?: number;
  maxCostPer1kUsd?: number;
  maxLatencyMs?: number;
  /** Étiquettes de conformité exigées (ex. `aiact.gpai`). */
  complianceTags?: string[];
}

export interface ModelCandidate {
  id: string;
  provider: string;
  costPer1kTokensUsd: number;
  p50LatencyMs: number;
  /** 0..1 */
  quality: number;
  processingRegions: string[];
  /** Plus haut niveau de risque que ce modèle est habilité à traiter. */
  maxRiskLevel: RiskLevel;
  complianceTags: string[];
}

export interface RoutingDecision {
  selected: ModelCandidate | null;
  ranked: Array<{ id: string; score: number }>;
  excluded: Array<{ id: string; reasons: string[] }>;
  /** Hérité du risque : le routage ne peut jamais le baisser. */
  requiresHuman: boolean;
  reason: string;
}

// ── Containment ──────────────────────────────────────────────────────────────

export type ContainmentKind =
  | "block"
  | "suspend"
  | "circuit_open"
  | "escalate_human"
  | "freeze_physical"
  | "release";

export interface ContainmentAction {
  kind: ContainmentKind;
  tenantId: string;
  agentId: string;
  reason: string;
  atMs: number;
  untilMs?: number;
  source: "policy" | "drift" | "physical" | "operator" | "session" | "mandate";
}

// ── Physical AI (interfaces uniquement) ──────────────────────────────────────

export type PhysicalAgentKind = "cobot" | "mobile_robot" | "humanoid" | "vehicle" | "actuator";

export interface PhysicalZone {
  id: string;
  riskClass: RiskLevel;
}

export interface PhysicalCommandIntent {
  agentId: string;
  /** Verbe de commande, `[a-z0-9_.-]+`. */
  command: string;
  zoneId: string;
  params?: Record<string, number | string | boolean>;
}

export interface PhysicalAgentStatus {
  state: RobotLockState;
  zoneId: string | null;
  ownerPresent: boolean;
  atMs: number;
}

/**
 * Même contrat d'autorisation / monitoring que les agents logiciels.
 * TODO(physical-validation): aucune implémentation n'est fournie — les preuves
 * navigateur ne constituent pas une autorisation physique validée.
 */
export interface IPhysicalAgent {
  readonly agentId: string;
  readonly kind: PhysicalAgentKind;
  status(): Promise<PhysicalAgentStatus>;
  /** Restriction : ne demande jamais d'autorisation. */
  freeze(reason: string): Promise<void>;
  /** Mouvement : exige un jeton produit par le control plane. */
  submit(command: PhysicalCommandIntent, authz: AuthzToken): Promise<{ accepted: boolean; reason?: string }>;
}

// ── Demande d'action & résultats ─────────────────────────────────────────────

export type MandateStatus = "active" | "revoked" | "expired";

export type MandateRefusal =
  | "MANDATE_REQUIRED"
  | "MANDATE_UNKNOWN"
  | "MANDATE_REVOKED"
  | "MANDATE_EXPIRED"
  | "MANDATE_AGENT_MISMATCH"
  | "MANDATE_PRINCIPAL_MISMATCH"
  | "MANDATE_ACTION_DENIED"
  | "MANDATE_ACTION_OUT_OF_SCOPE"
  | "MANDATE_BUDGET_EXCEEDED"
  | "MANDATE_COST_EXCEEDED"
  | "MANDATE_REGION_MISMATCH"
  | "MANDATE_DATA_CLASS"
  | "MANDATE_OPEN_STAR"
  | "MANDATE_FRAME_INVALID";

/** Cadre signé : ce que l'humain a autorisé, pas ce que l'agent a envie de faire. */
export interface MandateFrame {
  allowActions: string[];
  denyActions: string[];
  maxAmountUsd?: number;
  maxCostUsd?: number;
  dataClasses?: string[];
  dataRegion?: string;
  purposeHash: string;
  expiresAtMs: number;
}

export interface Mandate {
  mandateId: string;
  tenantId: string;
  agentId: string;
  principalId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  status: MandateStatus;
  frame: MandateFrame;
  prevMandateId: string | null;
  mandateHash: string;
  spentAmountUsd: number;
  spentCostUsd: number;
  hemo: {
    channel: HemoChannel;
    challengeNonceHash: string;
    ownerScore: number;
  };
}

export interface ActRequest {
  tenantId: string;
  agentId: string;
  principalId: string;
  kind?: AgentEventKind;
  action: string;
  payload?: unknown;
  amountUsd?: number;
  costUsd?: number;
  latencyMs?: number;
  model?: string;
  dataRegion?: string;
  dataClass?: string;
  /** Jeton de mandat multi-actions. Absent = flux historique (une action). */
  mandateId?: string;
  riskHint?: RiskLevel;
  routing?: RoutingNeeds;
  otel?: OtelContext;
}

export type DenyReason =
  | "INVALID_REQUEST"
  | "ADMISSION_REFUSED"
  | "HEMO_REFUSED"
  | "AUTHORIZATION_REFUSED"
  | "LEDGER_UNAVAILABLE"
  | "NO_COMPLIANT_MODEL"
  | "PHYSICAL_EXECUTION_NOT_VALIDATED"
  | "MANDATE_REFUSED"
  | "RADIO_REFUSED";

export interface ExecutionRequest {
  event: AgentEvent;
  payload: unknown;
  risk: RiskDecision;
  routing: RoutingDecision | null;
  /** Non nul ⇔ l'action était critique et HEMO a validé. */
  authz: AuthzToken | null;
}
export type Executor = (req: ExecutionRequest) => Promise<unknown>;

export type ActResult =
  | { status: "executed"; risk: RiskDecision; routing: RoutingDecision | null; authorized: boolean; output: unknown; auditSeq: number | null }
  | {
      status: "human_required";
      risk: RiskDecision;
      intentHash: string;
      /** Canal attendu par classe d'appareil. */
      channels: Record<HemoDeviceClass, HemoChannel>;
      gateAction: string;
      sealMaxAgeMs: number;
      /** action = jeton one-shot ; mandate = émission / extension de mandat. */
      bind?: "action" | "mandate";
    }
  | { status: "denied"; reason: DenyReason; detail: string; risk?: RiskDecision }
  | { status: "blocked"; detail: string; containmentKind: ContainmentKind }
  | { status: "failed"; risk: RiskDecision; detail: string; authorized: boolean };
