/**
 * PATH-OS physical adapter — INTERFACES UNIQUEMENT.
 *
 * Même contrat d'autorisation et de monitoring que les agents logiciels :
 * une commande physique devient un `ActRequest` de kind `physical_command`
 * (toujours critique : plancher codé dans le risk-engine), et les signaux de
 * sécurité robotique (Owner Lock, zones ISO/TS 15066) se traduisent en
 * confinement.
 *
 * Ce paquet n'exécute rien. Le control plane refuse d'exécuter une commande
 * physique tant qu'aucun exécuteur physique validé n'est branché et activé
 * explicitement (cf. AGENTS.md : les preuves navigateur ne sont pas une
 * autorisation d'accès physique validée).
 *
 * TODO(physical-validation): validation indépendante, lecteur de confiance et
 * anti-rejeu attesté requis avant tout `IPhysicalAgent.submit` réel.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { RobotCommand, SafetyDecision } from "../ports/contracts";
export type { RobotCommand, SafetyDecision };
import type { ActRequest, ContainmentAction, PhysicalCommandIntent } from "../core/types";

export type { IPhysicalAgent, PhysicalAgentKind, PhysicalAgentStatus, PhysicalCommandIntent, PhysicalZone } from "../core/types";

const COMMAND_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

export function physicalIntentToRequest(
  intent: PhysicalCommandIntent,
  ctx: { tenantId: string; principalId: string },
): ActRequest | null {
  if (!COMMAND_RE.test(intent.command)) return null;
  return {
    tenantId: ctx.tenantId,
    principalId: ctx.principalId,
    agentId: intent.agentId,
    kind: "physical_command",
    action: `physical.${intent.command}`,
    payload: { zoneId: intent.zoneId, params: intent.params ?? {} },
  };
}

/** Owner Lock → confinement : arrêt de sécurité, arrêt d'urgence ou révocation = gel. */
export function containmentFromRobotLock(tenantId: string, agentId: string, cmd: RobotCommand): ContainmentAction | null {
  if (!(cmd.emergencyStop || cmd.safeStop || cmd.state === "revoked" || cmd.state === "safe_stop")) return null;
  return { kind: "freeze_physical", tenantId, agentId, reason: `ROBOT_LOCK:${cmd.state}:${cmd.reason}`, atMs: cmd.at, source: "physical" };
}

/** Distance de séparation franchie (SSM) → gel. */
export function containmentFromSafety(tenantId: string, agentId: string, d: SafetyDecision): ContainmentAction | null {
  if (!d.stop) return null;
  return { kind: "freeze_physical", tenantId, agentId, reason: `SAFETY_STOP:${d.subject}:${d.zone}`, atMs: d.at, source: "physical" };
}
