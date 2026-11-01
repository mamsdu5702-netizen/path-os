/**
 * Politique de base PATH-OS — toujours appliquée, non retirable.
 *
 * Invariants :
 *  - un niveau de risque = MAX des règles qui matchent ;
 *  - une action qu'aucune règle « classifiante » ne reconnaît est CRITIQUE
 *    (fail-closed) : un pack tenant PEUT classifier une action inconnue à un
 *    niveau plus bas (le tenant connaît ses outils), mais JAMAIS abaisser le
 *    plancher ci-dessous (verbes destructeurs / financiers, seuils monétaires,
 *    commandes physiques, confinement) ;
 *  - les seuils monétaires reprennent ceux du Shadow Gate UPoL.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { DEFAULT_SHADOW_CONFIG } from "../ports/shadow";
import type { PolicyRule, PolicyPack } from "../core/types";

export const UNCLASSIFIED_LEVEL = "critical" as const;

/** Verbes dont la criticité n'est pas négociable par un pack tenant. */
const CRITICAL_VERB_FLOOR = [
  "*.delete", "*.destroy", "*.transfer*", "*.payout*", "*.withdraw*", "*.sign*",
  "*.approve", "*.deploy", "*.export", "*.grant*", "*.revoke*",
];
const floorRules: PolicyRule[] = CRITICAL_VERB_FLOOR.map((glob) => ({
  id: `baseline.floor.${glob.replace(/[^a-z]/g, "")}`,
  match: { action: glob },
  level: "critical" as const,
  escalationOnly: true,
}));

export const BASELINE_PACK: PolicyPack = {
  id: "pathos.baseline",
  version: "1",
  description: "Socle PATH-OS : lecture seule et télémétrie bas risque, tout le reste critique.",
  rules: [
    { id: "baseline.telemetry", match: { action: "*", kinds: ["trace", "model_call"] }, level: "low" },
    { id: "baseline.read", match: { action: "*.read", kinds: ["tool_call", "intent"] }, level: "low" },
    { id: "baseline.get", match: { action: "*.get", kinds: ["tool_call", "intent"] }, level: "low" },
    { id: "baseline.list", match: { action: "*.list", kinds: ["tool_call", "intent"] }, level: "low" },
    { id: "baseline.search", match: { action: "*.search", kinds: ["tool_call", "intent"] }, level: "low" },
    {
      id: "baseline.amount.elevated",
      match: { action: "*", minAmountUsd: DEFAULT_SHADOW_CONFIG.microThresholdUsd + 0.01 },
      level: "elevated",
      escalationOnly: true,
    },
    {
      id: "baseline.amount.critical",
      match: { action: "*", minAmountUsd: DEFAULT_SHADOW_CONFIG.hotThresholdUsd },
      level: "critical",
      escalationOnly: true,
    },
    { id: "baseline.physical", match: { action: "*", kinds: ["physical_command"] }, level: "critical", escalationOnly: true },
    { id: "baseline.containment", match: { action: "pathos.containment.*" }, level: "critical", escalationOnly: true },
    ...floorRules,
  ],
};
