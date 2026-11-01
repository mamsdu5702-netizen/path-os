/**
 * PATH-Mandate : le cadre survit à la millième action ; hors cadre = stop.
 */
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@path-os/core/hash";
import type { MandateFrame } from "@path-os/core";
import { harness, kinds, makeProof } from "./helpers";

async function frame(over: Partial<MandateFrame> = {}): Promise<MandateFrame> {
  return {
    allowActions: ["crm.contact.read", "llm.chat.complete"],
    denyActions: ["payments.*"],
    maxAmountUsd: 0,
    dataRegion: "eu",
    purposeHash: await sha256Hex("eu brief, no payments"),
    expiresAtMs: Date.now() + 6 * 3_600_000,
    ...over,
  };
}

describe("PATH-Mandate", () => {
  it("sans preuve : human_required, bind=mandate, rien n'est émis", async () => {
    const h = harness();
    const r = await h.cp.issueMandate({ tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame() });
    expect(r).toMatchObject({ status: "human_required", bind: "mandate" });
    expect(h.executor).not.toHaveBeenCalled();
    expect(await kinds(h)).toEqual(["human_required"]);
  });

  it("étoile ouverte refusée", async () => {
    const h = harness();
    const r = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame({ allowActions: ["*"] }) },
      makeProof(h.server),
    );
    expect(r).toMatchObject({ status: "denied", reason: "MANDATE_REFUSED", detail: "MANDATE_OPEN_STAR" });
  });

  it("action dans le cadre : exécutée et liée au mandat", async () => {
    const h = harness();
    const issued = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame() },
      makeProof(h.server),
    );
    expect(issued.status).toBe("issued");
    if (issued.status !== "issued") return;
    const r = await h.cp.act(h.req({ action: "crm.contact.read", dataRegion: "eu", mandateId: issued.mandate.mandateId, payload: { id: "C-1" } }));
    expect(r.status).toBe("executed");
    const recs = await h.ledger.list(h.tenantId);
    expect(recs.some((x) => x.kind === "executed" && x.mandate?.mandateId === issued.mandate.mandateId)).toBe(true);
  });

  it("action hors cadre : refus, aucun effet, agent suspendu", async () => {
    const h = harness();
    const issued = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame() },
      makeProof(h.server),
    );
    if (issued.status !== "issued") return;
    const r = await h.cp.act(h.req({ mandateId: issued.mandate.mandateId, amountUsd: 50, dataRegion: "eu" }));
    expect(r).toMatchObject({ status: "denied", reason: "MANDATE_REFUSED", detail: "MANDATE_ACTION_DENIED" });
    expect(h.executor).not.toHaveBeenCalled();
    expect(h.containment.status(h.tenantId, h.req().agentId).state).toBe("suspended");
    expect(await kinds(h)).toContain("mandate_violation");
  });

  it("autre humain : refus principal", async () => {
    const h = harness();
    const issued = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame() },
      makeProof(h.server),
    );
    if (issued.status !== "issued") return;
    const r = await h.cp.act(h.req({ principalId: "bob", action: "crm.contact.read", dataRegion: "eu", mandateId: issued.mandate.mandateId }));
    expect(r).toMatchObject({ detail: "MANDATE_PRINCIPAL_MISMATCH" });
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("rebind : ancien mandat mort, nouvel acte dans le nouveau cadre", async () => {
    const h = harness();
    const first = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame() },
      makeProof(h.server),
    );
    if (first.status !== "issued") return;
    await h.cp.act(h.req({ mandateId: first.mandate.mandateId, amountUsd: 1, dataRegion: "eu" }));
    const next = await h.cp.issueMandate(
      { tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice", frame: await frame(), prevMandateId: first.mandate.mandateId },
      makeProof(h.server),
    );
    expect(next.status).toBe("issued");
    if (next.status !== "issued") return;
    expect(next.mandate.prevMandateId).toBe(first.mandate.mandateId);
    const old = await h.cp.getMandate(h.tenantId, first.mandate.mandateId);
    expect(old?.status).toBe("revoked");
    const ok = await h.cp.act(h.req({ action: "crm.contact.read", dataRegion: "eu", mandateId: next.mandate.mandateId, payload: { id: "C-2" } }));
    expect(ok.status).toBe("executed");
  });
});
