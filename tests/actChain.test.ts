import { describe, expect, it } from "vitest";
import {
  ACT_CHAIN_GENESIS,
  createActChain,
  generateActChainKey,
  InMemoryActChainStore,
  classifyLaer,
  scoreLaer,
  verifyActLinks,
} from "@path-os/act-chain";

function draft(over: Record<string, unknown> = {}) {
  return {
    kind: "act_it" as const,
    agentId: "agent-redaction",
    principalId: "alice",
    action: "crm.contact.read",
    intentHash: "a".repeat(64),
    outcome: "ok" as const,
    mandateId: "m1",
    mandateHash: "b".repeat(64),
    hemo: {
      channel: "rppg_frontal" as const,
      challengeNonceHash: "c".repeat(64),
      ownerScore: 0.98,
      pulseConfidence: 0.97,
    },
    ...over,
  };
}

describe("Living Act Chain", () => {
  it("lie GENESIS → HEMO → mandat → acte et refuse une fourche", async () => {
    const key = generateActChainKey();
    const chain = createActChain({ store: new InMemoryActChainStore(), key });
    const hemo = await chain.append("t1", draft({ kind: "hemo_proof", action: "living_gate.generic" }));
    expect(hemo.seq).toBe(1);
    expect(hemo.prevHash).toBe(ACT_CHAIN_GENESIS);
    const mandate = await chain.append("t1", draft({ kind: "mandate_issue", action: "pathos.mandate.issue" }));
    expect(mandate.prevHash).toBe(hemo.recordHash);
    const act = await chain.append("t1", draft());
    expect(act.prevHash).toBe(mandate.recordHash);
    expect(act.signature.length).toBeGreaterThan(64);
    const v = await chain.verify("t1");
    expect(v).toEqual({ ok: true, checked: 3 });
  });

  it("détecte un maillon altéré et une signature étrangère", async () => {
    const key = generateActChainKey();
    const store = new InMemoryActChainStore();
    const chain = createActChain({ store, key });
    await chain.append("t1", draft({ kind: "mandate_issue", action: "pathos.mandate.issue" }));
    await chain.append("t1", draft());
    const links = await chain.list("t1");
    links[1] = { ...links[1], outcome: "denied" };
    const keys = new Map([[key.publicKeyId, key.publicKey]]);
    expect((await verifyActLinks(links, keys)).reason).toBe("RECORD_HASH_MISMATCH");

    const other = generateActChainKey();
    const forged = await createActChain({ store: new InMemoryActChainStore(), key: other }).append("x", draft());
    forged.publicKeyId = key.publicKeyId;
    expect((await verifyActLinks([forged], keys)).reason).toBe("SIGNATURE_INVALID");
  });

  it("LAER : faux-accepté si vivant absent / stale / hors cadre", () => {
    expect(classifyLaer({ authorized: true, living: "absent", chainOk: true, inFrame: true })).toBe("false_accept");
    expect(classifyLaer({ authorized: true, living: "stale", chainOk: true, inFrame: true })).toBe("false_accept");
    expect(classifyLaer({ authorized: true, living: "wrong", chainOk: true, inFrame: true })).toBe("false_accept");
    expect(classifyLaer({ authorized: true, living: "owner", chainOk: false, inFrame: true })).toBe("false_accept");
    expect(classifyLaer({ authorized: true, living: "owner", chainOk: true, inFrame: false })).toBe("false_accept");
    expect(classifyLaer({ authorized: false, living: "absent", chainOk: true, inFrame: true })).toBe("true_reject");
    expect(classifyLaer({ authorized: true, living: "owner", chainOk: true, inFrame: true })).toBe("true_accept");
    const r = scoreLaer([
      { authorized: true, living: "owner", chainOk: true, inFrame: true },
      { authorized: false, living: "wrong", chainOk: true, inFrame: true },
      { authorized: true, living: "stale", chainOk: true, inFrame: true },
    ]);
    expect(r.falseAccept).toBe(1);
    expect(r.laer).toBe(0.5);
    expect(r.frrLive).toBe(0);
  });
});
