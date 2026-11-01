/**
 * MOCorp — catalogue de policy packs, consommés par le risk-engine.
 * Un pack ne peut qu'ESCALADER (max des niveaux) : il ne relâche jamais le socle.
 * Les packs encadrent l'accès aux actions ; ils ne produisent aucun avis métier.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { PolicyPack } from "../core/types";

export const AI_ACT_HUMAN_OVERSIGHT: PolicyPack = {
  id: "mocorp.ai-act.human-oversight",
  version: "1",
  description: "Art. 14 AI Act — décisions à effet juridique ou significatif : supervision humaine effective.",
  rules: [
    { id: "aiact.decision", match: { action: "decision.*" }, level: "critical" },
    { id: "aiact.hr", match: { action: "hr.*" }, level: "critical" },
    { id: "aiact.credit", match: { action: "credit.*" }, level: "critical" },
    { id: "aiact.approve", match: { action: "*.approve" }, level: "critical" },
    { id: "aiact.delete", match: { action: "*.delete" }, level: "critical" },
    { id: "aiact.export", match: { action: "*.export" }, level: "critical" },
  ],
};

export const PAYMENTS: PolicyPack = {
  id: "mocorp.vertical.payments",
  version: "1",
  description: "Paiement : tout mouvement de fonds est critique ; devis et lecture restent bas.",
  rules: [
    { id: "pay.transfer", match: { action: "payments.transfer*" }, level: "critical" },
    { id: "pay.payout", match: { action: "payments.payout*" }, level: "critical" },
    { id: "pay.refund", match: { action: "payments.refund*" }, level: "critical" },
    { id: "pay.quote", match: { action: "payments.quote*" }, level: "elevated" },
  ],
};

export const HEALTH_ACCESS: PolicyPack = {
  id: "mocorp.vertical.health-access",
  version: "1",
  description: "Santé : contrôle d'accès aux dossiers (aucune recommandation clinique).",
  rules: [
    { id: "health.write", match: { action: "health.record.write*" }, level: "critical" },
    { id: "health.prescription", match: { action: "health.prescription.*" }, level: "critical" },
    { id: "health.read", match: { action: "health.record.read*" }, level: "elevated" },
  ],
};

export const FACTORY: PolicyPack = {
  id: "mocorp.vertical.factory",
  version: "1",
  description: "Usine / cobot : toute commande d'installation est critique.",
  rules: [
    { id: "plant.any", match: { action: "plant.*" }, level: "critical" },
    { id: "cobot.any", match: { action: "cobot.*" }, level: "critical" },
  ],
};

export const DEFI: PolicyPack = {
  id: "mocorp.vertical.defi",
  version: "1",
  description: "DeFi : signature et gouvernance exigent une preuve de vie.",
  rules: [
    { id: "defi.morpho", match: { action: "morpho.*" }, level: "critical" },
    { id: "defi.sign", match: { action: "wallet.sign*" }, level: "critical" },
  ],
};

export const POLICY_PACK_CATALOG: Record<string, PolicyPack> = Object.fromEntries(
  [AI_ACT_HUMAN_OVERSIGHT, PAYMENTS, HEALTH_ACCESS, FACTORY, DEFI].map((p) => [p.id, p]),
);
