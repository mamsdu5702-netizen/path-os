import { describe, expect, it } from "vitest";
import { createPathOs } from "../sdk";
import { SimulatedLivingGate } from "../demo/simulatedGate";
import { matchOwner, strangerTemplate, templateFromSignal } from "../demo/local-camera/localPulse";
import { pulseProof } from "../demo/local-camera/proof";

function sine(bpm: number, fps = 30, sec = 8.5) {
  const n = Math.round(fps * sec);
  const green: number[] = [];
  const times: number[] = [];
  const f = bpm / 60;
  for (let i = 0; i < n; i++) {
    times.push(i * (1000 / fps));
    green.push(118 + 5 * Math.sin(2 * Math.PI * f * (i / fps)));
  }
  return templateFromSignal(green, times)!;
}

describe("local camera demo wires into PATH-OS without a network", () => {
  const req = {
    agentId: "clerk",
    principalId: "you",
    action: "payments.transfer.create" as const,
    amountUsd: 12_000,
    payload: { to: "vendor", amount: 12_000 },
  };

  it("refuses the transfer until the enrolled pulse proves it", async () => {
    const gate = new SimulatedLivingGate();
    const executed: string[] = [];
    const pathOs = createPathOs({
      tenant: { tenantId: "local-demo" },
      gate,
      requireOpposableAudit: false,
      executor: async ({ event }) => {
        executed.push(event.action);
        return { ok: true };
      },
    });

    const first = await pathOs.act(req);
    expect(first.status).toBe("human_required");
    expect(executed).toEqual([]);

    const owner = sine(72);
    const proof = pulseProof(gate, {
      principalId: "you",
      ownerMatch: matchOwner(owner, owner),
      probe: owner,
    });
    const second = await pathOs.act(req, proof);
    expect(second.status).toBe("executed");
    expect(executed).toEqual(["payments.transfer.create"]);
  });

  it("a stranger template cannot move the money", async () => {
    const gate = new SimulatedLivingGate();
    const executed: string[] = [];
    const pathOs = createPathOs({
      tenant: { tenantId: "local-demo" },
      gate,
      requireOpposableAudit: false,
      executor: async ({ event }) => {
        executed.push(event.action);
        return { ok: true };
      },
    });

    const owner = sine(66);
    const proof = pulseProof(gate, {
      principalId: "you",
      ownerMatch: matchOwner(owner, strangerTemplate(owner)),
      probe: strangerTemplate(owner),
    });
    const r = await pathOs.act(req, proof);
    expect(r.status).toBe("denied");
    if (r.status === "denied") expect(r.detail).toBe("OWNER_NOT_MATCHED");
    expect(executed).toEqual([]);
  });
});
