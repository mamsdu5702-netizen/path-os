/**
 * MOCorp — Evidence Desk : export opposable pour LNE, assureurs, auditeurs.
 *
 * Le bundle contient la chaîne d'enregistrements (empreintes uniquement :
 * humain via hash de nonce, sceau, jeton haché, action, horodatage), sa
 * vérification d'intégrité et un hash d'ensemble. Aucun payload, aucun
 * signal biométrique, aucune image.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { verifyRecords, type Ledger } from "../audit-ledger";
import { canonicalJson, sha256Hex } from "../core/hash";
import type { AuditRecord, HemoChannel, RiskLevel } from "../core/types";

export interface EvidenceAuthorization {
  seq: number;
  atMs: number;
  agentId: string;
  principalId: string;
  action: string;
  intentHash: string;
  riskLevel: RiskLevel;
  channel: HemoChannel;
  challengeNonceHash: string;
  kernelHash?: string;
  auditEventHash?: string;
  pulseConfidence: number;
  tokenHash: string;
  expiresAtMs: number;
}

export interface EvidenceBundle {
  schema: "pathos.evidence.v1";
  tenantId: string;
  generatedAtMs: number;
  range: { fromSeq: number; toSeq: number };
  chain: { verified: boolean; brokenAtSeq?: number; reason?: string };
  summary: {
    records: number;
    humanRequired: number;
    authorizationsGranted: number;
    authorizationsDenied: number;
    executed: number;
    blocked: number;
    mandatesIssued: number;
    mandateViolations: number;
  };
  authorizations: EvidenceAuthorization[];
  records: AuditRecord[];
  bundleHash: string;
}

const count = (rs: AuditRecord[], kind: AuditRecord["kind"]) => rs.filter((r) => r.kind === kind).length;

async function hashBundle(b: Omit<EvidenceBundle, "bundleHash">): Promise<string> {
  return sha256Hex(`pathos.evidence.v1|${canonicalJson(b)}`);
}

export async function buildEvidenceBundle(
  ledger: Ledger,
  tenantId: string,
  opts: { fromSeq?: number; toSeq?: number; now?: () => number } = {},
): Promise<EvidenceBundle> {
  const records = await ledger.list(tenantId, { fromSeq: opts.fromSeq, toSeq: opts.toSeq });
  const v = await verifyRecords(records);

  const authorizations: EvidenceAuthorization[] = records
    .filter((r) => r.kind === "authorization_granted" && r.hemo && r.authz)
    .map((r) => ({
      seq: r.seq,
      atMs: r.atMs,
      agentId: r.agentId,
      principalId: r.principalId,
      action: r.action,
      intentHash: r.intentHash,
      riskLevel: r.riskLevel,
      channel: r.hemo!.channel,
      challengeNonceHash: r.hemo!.challengeNonceHash,
      kernelHash: r.hemo!.kernelHash,
      auditEventHash: r.hemo!.auditEventHash,
      pulseConfidence: r.hemo!.pulseConfidence,
      tokenHash: r.authz!.tokenHash,
      expiresAtMs: r.authz!.expiresAtMs,
    }));

  const body: Omit<EvidenceBundle, "bundleHash"> = {
    schema: "pathos.evidence.v1",
    tenantId,
    generatedAtMs: (opts.now ?? Date.now)(),
    range: { fromSeq: records[0]?.seq ?? 0, toSeq: records.at(-1)?.seq ?? 0 },
    chain: { verified: v.ok, brokenAtSeq: v.brokenAtSeq, reason: v.reason },
    summary: {
      records: records.length,
      humanRequired: count(records, "human_required"),
      authorizationsGranted: authorizations.length,
      authorizationsDenied: count(records, "authorization_denied"),
      executed: count(records, "executed"),
      blocked: count(records, "blocked"),
      mandatesIssued: count(records, "mandate_issued") + count(records, "mandate_rebind"),
      mandateViolations: count(records, "mandate_violation"),
    },
    authorizations,
    records,
  };
  return { ...body, bundleHash: await hashBundle(body) };
}

/** Re-vérifie un bundle reçu : hash d'ensemble ET chaîne interne. */
export async function verifyEvidenceBundle(bundle: EvidenceBundle): Promise<boolean> {
  const { bundleHash, ...body } = bundle;
  if ((await hashBundle(body)) !== bundleHash) return false;
  return (await verifyRecords(bundle.records)).ok;
}

export const exportEvidenceJson = (bundle: EvidenceBundle): string => JSON.stringify(bundle, null, 2);
