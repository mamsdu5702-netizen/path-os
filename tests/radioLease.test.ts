import { describe, expect, it } from "vitest";
import { createRadioLeaseService } from "@path-os/radio-lease";
import { harness, makeProof } from "./helpers";

describe("Radio Living Seal", () => {
  it("sans bail : acte critique refusé, CSI ne remplace pas l'optique", async () => {
    const radio = createRadioLeaseService({ maxAgeMs: 3_000, forbidSimulated: true });
    const h = harness({ deps: { radio, requireRadio: true } });
    const r = await h.cp.act(h.req({ amountUsd: 50 }), makeProof(h.server));
    expect(r).toMatchObject({ status: "denied", reason: "RADIO_REFUSED", detail: "RADIO_LEASE_ABSENT" });
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("bail ouvert + battement CSI cohérent : autorise", async () => {
    const radio = createRadioLeaseService({ maxAgeMs: 3_000 });
    const h = harness({ deps: { radio, requireRadio: true } });
    radio.open({ tenantId: h.tenantId, principalId: "alice", simulated: true }, Date.now());
    radio.beat(h.tenantId, "alice", {
      capturedAtMs: Date.now(),
      hardwareReady: true,
      quality: 0.8,
      present: true,
      bpm: 66,
      coherence: 0.7,
      source: "csi",
    });
    const r = await h.cp.act(h.req({ amountUsd: 50 }), makeProof(h.server));
    expect(r.status).toBe("executed");
  });

  it("corps hors champ ou pouls radio en conflit : refuse", async () => {
    const radio = createRadioLeaseService({ maxAgeMs: 3_000 });
    const h = harness({ deps: { radio, requireRadio: true } });
    radio.open({ tenantId: h.tenantId, principalId: "alice" }, Date.now());
    radio.beat(h.tenantId, "alice", {
      capturedAtMs: Date.now(),
      hardwareReady: true,
      quality: 0.9,
      present: true,
      bpm: 120,
      source: "csi",
    });
    const r = await h.cp.act(h.req({ amountUsd: 50 }), makeProof(h.server));
    expect(r).toMatchObject({ status: "denied", reason: "RADIO_REFUSED", detail: "RADIO_BPM_CONFLICT" });
  });

  it("fermeture du bail : plus aucun acte critique", async () => {
    const radio = createRadioLeaseService({ maxAgeMs: 60_000 });
    const h = harness({ deps: { radio, requireRadio: true } });
    radio.open({ tenantId: h.tenantId, principalId: "alice", simulated: true }, Date.now());
    radio.close(h.tenantId, "alice", Date.now());
    const r = await h.cp.act(h.req({ amountUsd: 50 }), makeProof(h.server));
    expect(r).toMatchObject({ status: "denied", reason: "RADIO_REFUSED", detail: "RADIO_LEASE_CLOSED" });
  });
});
