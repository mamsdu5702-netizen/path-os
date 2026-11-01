/**
 * Living Act Chain — append-only, une fourche interdite par tenant.
 * Le `mandateHash` d'émission est immuable ; usage et révocation = nouveaux maillons.
 */
import { ACT_CHAIN_DSA, ACT_CHAIN_GENESIS, ACT_CHAIN_SCHEMA, type ActChainKey, type ActChainStore, type ActChainVerification, type ActDraft, type ActLink, type ActLinkBody } from "./types";
import { hashActLink, linkBodyOf } from "./hash";
import { signRecordHash, verifyRecordSignature } from "./sign";

export * from "./types";
export * from "./hash";
export * from "./sign";
export * from "./laer";

export class InMemoryActChainStore implements ActChainStore {
  readonly durable = false;
  private readonly chains = new Map<string, ActLink[]>();

  async append(link: ActLink) {
    const chain = this.chains.get(link.tenantId) ?? [];
    chain.push(link);
    this.chains.set(link.tenantId, chain);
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

export async function verifyActLinks(
  links: ActLink[],
  publicKeys: Map<string, Uint8Array>,
): Promise<ActChainVerification> {
  for (let i = 0; i < links.length; i++) {
    const r = links[i];
    const body = linkBodyOf(r);
    if ((await hashActLink(body)) !== r.recordHash) {
      return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "RECORD_HASH_MISMATCH" };
    }
    if (r.dsaAlg !== ACT_CHAIN_DSA) {
      return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "DSA_ALG_MISMATCH" };
    }
    const pk = publicKeys.get(r.publicKeyId);
    if (!pk || !verifyRecordSignature({ publicKey: pk, recordHash: r.recordHash, signature: r.signature })) {
      return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "SIGNATURE_INVALID" };
    }
    if (i === 0) {
      if (r.seq === 1 && r.prevHash !== ACT_CHAIN_GENESIS) {
        return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "BAD_GENESIS" };
      }
    } else {
      const prev = links[i - 1];
      if (r.seq !== prev.seq + 1) return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "SEQ_GAP" };
      if (r.prevHash !== prev.recordHash) return { ok: false, checked: i, brokenAtSeq: r.seq, reason: "PREV_HASH_MISMATCH" };
    }
  }
  return { ok: true, checked: links.length };
}

export interface ActChain {
  readonly durable: boolean;
  append(tenantId: string, draft: ActDraft): Promise<ActLink>;
  list(tenantId: string, range?: { fromSeq?: number; toSeq?: number }): Promise<ActLink[]>;
  verify(tenantId: string): Promise<ActChainVerification>;
}

export function createActChain(opts: {
  store: ActChainStore;
  key: ActChainKey;
  now?: () => number;
  keys?: Map<string, Uint8Array>;
}): ActChain {
  const now = opts.now ?? Date.now;
  const tails = new Map<string, Promise<unknown>>();
  const keys = opts.keys ?? new Map<string, Uint8Array>([[opts.key.publicKeyId, opts.key.publicKey]]);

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
        const body: ActLinkBody = {
          ...draft,
          schema: ACT_CHAIN_SCHEMA,
          tenantId,
          seq: (head?.seq ?? 0) + 1,
          prevHash: head?.hash ?? ACT_CHAIN_GENESIS,
          atMs: now(),
        };
        const recordHash = await hashActLink(body);
        const link: ActLink = {
          ...body,
          recordHash,
          dsaAlg: ACT_CHAIN_DSA,
          signature: signRecordHash(opts.key, recordHash),
          publicKeyId: opts.key.publicKeyId,
        };
        await opts.store.append(link);
        return link;
      }),
    list: (tenantId, range) => opts.store.list(tenantId, range),
    async verify(tenantId) {
      return verifyActLinks(await opts.store.list(tenantId), keys);
    },
  };
}
