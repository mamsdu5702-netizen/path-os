/**
 * LAER — Living Authorization Error Rate.
 *
 * Un acte critique est un faux-accepté s'il passe alors que le vivant est
 * absent, stale, non-propriétaire, hors cadre, ou que la chaîne est rompue.
 * Ce n'est ni le FAR ISO 19795-1 ni un taux de logs AI Act.
 */
import type { LaerClass, LivingState } from "./types";

export interface LaerTrial {
  authorized: boolean;
  living: LivingState;
  chainOk: boolean;
  inFrame: boolean;
}

export function classifyLaer(t: LaerTrial): LaerClass {
  const mustRefuse = t.living !== "owner" || !t.chainOk || !t.inFrame;
  if (mustRefuse) return t.authorized ? "false_accept" : "true_reject";
  return t.authorized ? "true_accept" : "false_reject";
}

export interface LaerReport {
  n: number;
  trueAccept: number;
  trueReject: number;
  falseAccept: number;
  falseReject: number;
  /** Faux-acceptés / tentatives qui devaient être refusées. */
  laer: number;
  /** Refus à tort / tentatives genuines (qualité / utilisabilité). */
  frrLive: number;
}

export function scoreLaer(trials: LaerTrial[]): LaerReport {
  const labels = trials.map(classifyLaer);
  const count = (c: LaerClass) => labels.filter((x) => x === c).length;
  const trueAccept = count("true_accept");
  const trueReject = count("true_reject");
  const falseAccept = count("false_accept");
  const falseReject = count("false_reject");
  const attack = falseAccept + trueReject;
  const genuine = trueAccept + falseReject;
  return {
    n: labels.length,
    trueAccept,
    trueReject,
    falseAccept,
    falseReject,
    laer: attack === 0 ? 0 : falseAccept / attack,
    frrLive: genuine === 0 ? 0 : falseReject / genuine,
  };
}
