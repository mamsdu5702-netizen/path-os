/**
 * Living Act Chain — schéma v1.
 *
 * Une chaîne par tenant : engagement → preuve HEMO → mandat → acte IT/OT → reçu.
 * Liaison SHA-256 ; non-répudiation ML-DSA-65. Aucun signal, image ni payload.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { HemoChannel } from "../core/types";

export const ACT_CHAIN_SCHEMA = "pathos.act-chain.v1" as const;
export const ACT_CHAIN_DSA = "ML-DSA-65" as const;
export const ACT_CHAIN_GENESIS = "GENESIS";

export type ActKind =
  | "enroll_commitment"
  | "hemo_proof"
  | "mandate_issue"
  | "mandate_rebind"
  | "mandate_revoke"
  | "act_it"
  | "act_ot"
  | "receipt"
  | "checkpoint";

export type ActOutcome = "ok" | "denied" | "failed" | "pending";

/** Classe d'erreur d'autorisation vivante — protocole LNE / LAER. */
export type LaerClass =
  | "true_accept"
  | "true_reject"
  | "false_accept"
  | "false_reject";

export type LivingState = "owner" | "wrong" | "stale" | "absent";

export interface ActHemoRef {
  channel: HemoChannel;
  challengeNonceHash: string;
  ownerScore: number;
  pulseConfidence?: number;
}

export interface ActOtRef {
  zoneId: string;
  command: string;
  /** true = la commande vise un état sûr (STOP / freeze). */
  safeState: boolean;
}

export interface ActLinkBody {
  schema: typeof ACT_CHAIN_SCHEMA;
  tenantId: string;
  seq: number;
  prevHash: string;
  atMs: number;
  kind: ActKind;
  agentId: string;
  principalId: string;
  action: string;
  intentHash: string;
  outcome: ActOutcome;
  reason?: string;
  mandateId?: string;
  /** Hash d'émission immuable — jamais réécrit à l'usage. */
  mandateHash?: string;
  hemo?: ActHemoRef;
  ot?: ActOtRef;
}

export interface ActLink extends ActLinkBody {
  recordHash: string;
  dsaAlg: typeof ACT_CHAIN_DSA;
  /** Signature ML-DSA-65 de `recordHash` (hex). */
  signature: string;
  publicKeyId: string;
}

export type ActDraft = Omit<ActLinkBody, "schema" | "tenantId" | "seq" | "prevHash" | "atMs">;

export interface ActChainVerification {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  reason?: string;
}

export interface ActChainKey {
  publicKeyId: string;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  alg: typeof ACT_CHAIN_DSA;
}

export interface ActChainStore {
  readonly durable: boolean;
  append(link: ActLink): Promise<void>;
  head(tenantId: string): Promise<{ seq: number; hash: string } | null>;
  list(tenantId: string, range?: { fromSeq?: number; toSeq?: number }): Promise<ActLink[]>;
}
