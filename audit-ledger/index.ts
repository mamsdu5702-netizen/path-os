/**
 * PATH-OS audit ledger — une seule hash-chain par tenant :
 * agent ↔ action ↔ humain (hash de nonce) ↔ sceau pulsatile ↔ horodatage.
 *
 * - isolation : chaîne distincte par `tenantId` ;
 * - minimisation : empreintes uniquement (jamais payload, signal ni image) ;
 * - ancre : passez un `LedgerAnchor` serveur. Sans ancre, le registre n'est pas opposable.
 *
 * InMemoryLedgerStore is not opposable after restart. Pass a durable
 * LedgerStore + LedgerAnchor. Without an anchor, a critical act is refused
 * when requireOpposableAudit is set.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { canonicalJson, sha256Hex } from "../core/hash";
import type { AuditDraft, AuditKind, AuditRecord } from "../core/types";

export const GENESIS = "GENESIS";

export interface LedgerStore {
  readonly durable: boolean;
  append(record: AuditRecord): Promise<void>;
  head(tenantId: string): Promise<{ seq: number; hash: string } | null>;
  list(tenantId: string, range?: { fromSeq?: number; toSeq?: number }): Promise<AuditRecord[]>;
}

export class InMemoryLedgerStore implements LedgerStore {
  readonly durable = false;
  private readonly chains = new Map<string, AuditRecord[]>();

  async append(record: AuditRecord) {
    const chain = this.chains.get(record.tenantId) ?? [];
    chain.push(record);
    this.chains.set(record.tenantId, chain);
  }
  async head(tenantId: string) {
    const last = this.chains.get(tenantId)?.at(-1);
    return last ? { seq: last.seq, hash: last.recordHash } : null;
  }
  async list(tenantId: string, range: { fromSeq?: number; toSeq?: number } = {}) {
    return (this.chains.get(tenantId) ?? []).filter(
      (r) => r.seq >= (range.fromSeq ?? 0) && r.seq <= (range.toSeq ?? Infinity),
    );
  }
}

export interface LedgerAnchor {
  anchor(record: AuditRecord): Promise<{ ok: boolean; reference?: string }>;
}

export interface ChainVerification {
  ok: boolean;
  checked: number;
  brokenAtSeq?: number;
  reason?: string;
}

async function hashRecord(r: Omit<AuditRecord, "recordHash">): Promise<string> {
  return sha256Hex(`pathos.ledger.v1|${canonicalJson(r)}`);
}

/** Vérifie liaison et hash d'une suite contiguë (plage ou chaîne entière). */
export async function verifyRecords(records: AuditRecord[]): Promise<ChainVerification> {
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const { recordHash, ...body } = r;
    if ((await hashRecord(body)) !== recordHash) {
      return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "RECORD_HASH_MISMATCH" };
    }
    if (i === 0) {
      if (r.seq === 1 && r.prevHash !== GENESIS) return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "BAD_GENESIS" };
    } else {
      const prev = records[i - 1];
      if (r.seq !== prev.seq + 1) return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "SEQ_GAP" };
      if (r.prevHash !== prev.recordHash) return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "PREV_HASH_MISMATCH" };
    }
  }
  return { ok: true, checked: records.length };
}

export interface Ledger {
  readonly durable: boolean;
  append(tenantId: string, draft: AuditDraft): Promise<{ record: AuditRecord; anchored: boolean }>;
  list(tenantId: string, range?: { fromSeq?: number; toSeq?: number }): Promise<AuditRecord[]>;
  verify(tenantId: string): Promise<ChainVerification>;
}

export function createLedger(opts: {
  store: LedgerStore;
  anchor?: LedgerAnchor;
  /** Enregistrements scellés côté serveur. Défaut : les autorisations accordées. */
  anchorKinds?: AuditKind[];
  now?: () => number;
}): Ledger {
  const now = opts.now ?? Date.now;
  const anchorKinds = new Set<AuditKind>(opts.anchorKinds ?? ["authorization_granted"]);
  const tails = new Map<string, Promise<unknown>>();

  /** Sérialise les ajouts d'un même tenant : pas de fourche de chaîne. */
  function serialize<T>(tenantId: string, job: () => Promise<T>): Promise<T> {
    const run = (tails.get(tenantId) ?? Promise.resolve()).then(job, job);
    tails.set(tenantId, run.catch(() => undefined));
    return run;
  }

  return {
    durable: opts.store.durable,

    append: (tenantId, draft) =>
      serialize(tenantId, async () => {
        const head = await opts.store.head(tenantId);
        const body: Omit<AuditRecord, "recordHash"> = {
          ...draft,
          tenantId,
          seq: (head?.seq ?? 0) + 1,
          prevHash: head?.hash ?? GENESIS,
          atMs: now(),
        };
        const record: AuditRecord = { ...body, recordHash: await hashRecord(body) };
        await opts.store.append(record);

        let anchored = false;
        if (opts.anchor && anchorKinds.has(record.kind)) {
          try {
            anchored = (await opts.anchor.anchor(record)).ok === true;
          } catch {
            anchored = false;
          }
        }
        return { record, anchored };
      }),

    list: (tenantId, range) => opts.store.list(tenantId, range),

    async verify(tenantId) {
      return verifyRecords(await opts.store.list(tenantId));
    },
  };
}
