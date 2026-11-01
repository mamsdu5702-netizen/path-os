/**
 * MOCorp — billing hooks : INTERFACES ONLY (aucune facturation simulée).
 * `deriveUsage` est pure : elle traduit le ledger en unités de mesure, sans
 * jamais décider d'un tarif.
 *
 * TODO(billing): branchement fournisseur de paiement (Stripe, etc.) hors scope.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { AuditRecord } from "../core/types";

export type UsageMeter = "events" | "critical_authorizations" | "routed_calls";

export interface UsageEvent {
  tenantId: string;
  atMs: number;
  meter: UsageMeter;
  quantity: number;
  /** Référence d'enregistrement ledger qui justifie la mesure. */
  recordHash: string;
}

export interface BillingHook {
  record(event: UsageEvent): Promise<void>;
}

export function deriveUsage(r: AuditRecord): UsageEvent[] {
  const base = { tenantId: r.tenantId, atMs: r.atMs, recordHash: r.recordHash, quantity: 1 };
  const out: UsageEvent[] = [];
  if (r.kind === "executed") out.push({ ...base, meter: "events" });
  if (r.kind === "authorization_granted") out.push({ ...base, meter: "critical_authorizations" });
  if (r.kind === "executed" && r.routing) out.push({ ...base, meter: "routed_calls" });
  return out;
}
