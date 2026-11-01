/**
 * Minimal PATH-OS loop. No camera, no money, no robot.
 * Critical acts stop until you pass a HemoProof from YOUR Living Gate.
 */
import { createPathOs } from "../sdk";
import { SimulatedLivingGate, simulatedProof } from "../demo/simulatedGate";

const gate = new SimulatedLivingGate();
const pathOs = createPathOs({
  tenant: { tenantId: "demo" },
  gate,
  requireOpposableAudit: false,
  executor: async ({ event }) => {
    console.log("executed", event.action);
    return { ok: true };
  },
});

const req = {
  agentId: "clerk",
  principalId: "sarah",
  action: "payments.transfer.create",
  amountUsd: 12000,
  payload: { to: "vendor", amount: 12000 },
};

const first = await pathOs.act(req);
console.log("without a living human:", first.status);

if (first.status === "human_required") {
  const proof = simulatedProof(gate, { principalId: "sarah" });
  const second = await pathOs.act(req, proof);
  console.log("with simulated proof (tests only):", second.status);
}
