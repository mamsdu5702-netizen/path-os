/**
 * Radio Living Seal — bail Wi‑Fi / CSI de la connexion à la déconnexion.
 *
 * Le champ radio ne remplace jamais l'identité optique. Il prouve qu'un
 * corps est encore dans le volume RF pendant toute la session numérique.
 * CSI absent ou matériel non branché = canal indisponible, jamais simulé
 * en production (`simulated` uniquement pour la démo Helvia).
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { randomId } from "../core/hash";

export const RADIO_LEASE_MAX_AGE_MS = 3_000;
export const RADIO_LEASE_DEMO_MAX_AGE_MS = 8 * 3_600_000;

export type RadioRefusal =
  | "RADIO_LEASE_ABSENT"
  | "RADIO_LEASE_CLOSED"
  | "RADIO_LEASE_STALE"
  | "RADIO_HARDWARE_MISSING"
  | "RADIO_NOT_PRESENT"
  | "RADIO_QUALITY_LOW"
  | "RADIO_BPM_CONFLICT"
  | "RADIO_COHERENCE_LOW"
  | "RADIO_SIMULATED_FORBIDDEN";

export interface RadioSample {
  capturedAtMs: number;
  hardwareReady: boolean;
  quality: number;
  present: boolean;
  bpm?: number;
  /** Cohérence CSI ↔ rPPG (0..1). */
  coherence?: number;
  source: "csi";
}

export interface RadioLease {
  leaseId: string;
  tenantId: string;
  principalId: string;
  openedAtMs: number;
  closedAtMs: number | null;
  lastSample: RadioSample | null;
  simulated: boolean;
}

export type RadioCheck = { ok: true; lease: RadioLease } | { ok: false; reason: RadioRefusal };

export interface RadioLeaseService {
  open(input: { tenantId: string; principalId: string; simulated?: boolean }, nowMs: number): RadioLease;
  beat(tenantId: string, principalId: string, sample: RadioSample): boolean;
  close(tenantId: string, principalId: string, nowMs: number): RadioLease | null;
  check(input: { tenantId: string; principalId: string; opticalBpm?: number }, nowMs: number): RadioCheck;
  snapshot(tenantId: string, principalId: string): RadioLease | null;
}

function keyOf(tenantId: string, principalId: string) {
  return `${tenantId}:${principalId}`;
}

export function createRadioLeaseService(opts: {
  maxAgeMs?: number;
  minQuality?: number;
  minCoherence?: number;
  /** Si true, un bail `simulated` est refusé. Défaut : false (démo). */
  forbidSimulated?: boolean;
} = {}): RadioLeaseService {
  const maxAgeMs = opts.maxAgeMs ?? RADIO_LEASE_MAX_AGE_MS;
  const minQuality = opts.minQuality ?? 0.5;
  const minCoherence = opts.minCoherence ?? 0.35;
  const rows = new Map<string, RadioLease>();

  return {
    open(input, nowMs) {
      const lease: RadioLease = {
        leaseId: randomId(12),
        tenantId: input.tenantId,
        principalId: input.principalId,
        openedAtMs: nowMs,
        closedAtMs: null,
        lastSample: null,
        simulated: input.simulated === true,
      };
      rows.set(keyOf(input.tenantId, input.principalId), lease);
      return lease;
    },

    beat(tenantId, principalId, sample) {
      const lease = rows.get(keyOf(tenantId, principalId));
      if (!lease || lease.closedAtMs != null) return false;
      if (lease.lastSample && sample.capturedAtMs <= lease.lastSample.capturedAtMs) return false;
      if (!Number.isFinite(sample.quality) || sample.quality < 0 || sample.quality > 1) return false;
      lease.lastSample = { ...sample, source: "csi" };
      return true;
    },

    close(tenantId, principalId, nowMs) {
      const lease = rows.get(keyOf(tenantId, principalId));
      if (!lease || lease.closedAtMs != null) return lease ?? null;
      lease.closedAtMs = nowMs;
      return lease;
    },

    snapshot(tenantId, principalId) {
      return rows.get(keyOf(tenantId, principalId)) ?? null;
    },

    check(input, nowMs) {
      const lease = rows.get(keyOf(input.tenantId, input.principalId));
      if (!lease) return { ok: false, reason: "RADIO_LEASE_ABSENT" };
      if (lease.closedAtMs != null) return { ok: false, reason: "RADIO_LEASE_CLOSED" };
      if (opts.forbidSimulated && lease.simulated) return { ok: false, reason: "RADIO_SIMULATED_FORBIDDEN" };

      const s = lease.lastSample;
      if (!s) {
        if (lease.simulated && !opts.forbidSimulated) return { ok: true, lease };
        return { ok: false, reason: "RADIO_HARDWARE_MISSING" };
      }
      if (!s.hardwareReady && !lease.simulated) return { ok: false, reason: "RADIO_HARDWARE_MISSING" };
      if (nowMs - s.capturedAtMs > maxAgeMs) return { ok: false, reason: "RADIO_LEASE_STALE" };
      if (!s.present) return { ok: false, reason: "RADIO_NOT_PRESENT" };
      if (s.quality < minQuality) return { ok: false, reason: "RADIO_QUALITY_LOW" };
      if (s.coherence != null && s.coherence < minCoherence) return { ok: false, reason: "RADIO_COHERENCE_LOW" };
      if (
        input.opticalBpm != null &&
        s.bpm != null &&
        Math.abs(s.bpm - input.opticalBpm) > 8
      ) {
        return { ok: false, reason: "RADIO_BPM_CONFLICT" };
      }
      return { ok: true, lease };
    },
  };
}
