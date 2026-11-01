/**
 * Le scénario de la page /path-os doit se dérouler comme il est raconté :
 * si le moteur change de comportement, la démo ne doit pas mentir.
 */
import { describe, expect, it } from "vitest";
import { createHelviaWorld, type StepOutcome } from "@path-os/demo/helviaScenario";

describe("scénario Helvia (démo web)", () => {
  it("chaque étape produit le résultat annoncé, dans l'ordre", async () => {
    const w = await createHelviaWorld();
    const out: Record<string, StepOutcome> = {};
    for (const s of w.steps) out[s.id] = await s.run();

    expect(out.read.verdict).toBe("ok");
    expect(out.read.headline).toContain("sans humain");

    expect(out.routing.verdict).toBe("ok");
    expect(out.routing.details.join(" ")).toContain("eu-small");
    expect(out.routing.details.join(" ")).toContain("us-cheap");

    expect(out.critical.verdict).toBe("pending");
    expect(w.effects.filter((e) => e.includes("payments.transfer"))).toHaveLength(1); // un seul virement, celui de l'étape 4

    expect(out.authorize.verdict).toBe("ok");
    expect(out.authorize.headline).toContain("après preuve humaine");

    expect(out.replay.verdict).toBe("refused");
    expect(out["wrong-person"].verdict).toBe("refused");
    expect(out["wrong-channel"].verdict).toBe("refused");

    expect(out.burst.verdict).toBe("alert");
    expect(out.suspend.verdict).toBe("refused");

    expect(out.release.verdict).toBe("ok");
    expect(out.release.headline).toContain("Sans preuve : preuve exigée");
    expect(out.release.headline).toContain("agent réactivé");

    expect(out["mandate-issue"].verdict).toBe("ok");
    expect(out["mandate-issue"].headline).toContain("Sans preuve : preuve exigée");
    expect(out["mandate-ok"].verdict).toBe("ok");
    expect(out["mandate-out"].verdict).toBe("refused");
    expect(out["mandate-out"].headline).toContain("MANDATE_REFUSED");
    expect(out["mandate-rebind"].verdict).toBe("ok");

    expect(out.physical.verdict).toBe("refused");
    expect(out.physical.headline).toContain("PHYSICAL_EXECUTION_NOT_VALIDATED");

    expect(out.disconnect.verdict).toBe("refused");
    expect(out.disconnect.headline).toContain("Bail radio fermé");

    // Aucun virement supplémentaire ni mouvement physique n'a pu s'exécuter.
    expect(w.effects.filter((e) => e.includes("payments.transfer"))).toHaveLength(1);
    expect(w.effects.some((e) => e.includes("physical."))).toBe(false);

    // Décisions affichées par la vitrine = décisions du moteur.
    const decisions = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.decision]));
    expect(decisions).toEqual({
      read: "allow", routing: "allow", critical: "step_up", authorize: "allow",
      replay: "deny", "wrong-person": "deny", "wrong-channel": "deny",
      burst: "contain", suspend: "contain", release: "allow",
      "mandate-issue": "allow", "mandate-ok": "allow", "mandate-out": "deny", "mandate-rebind": "allow",
      physical: "deny", disconnect: "deny",
    });
    expect(out.replay.codes.join(" ")).toContain("CHALLENGE_UNKNOWN_EXPIRED_OR_USED");
    expect(out["wrong-person"].codes.join(" ")).toContain("OWNER_NOT_MATCHED");

    const bundle = await w.pathOs.evidence();
    expect(bundle?.chain.verified).toBe(true);
    expect(bundle?.summary.authorizationsGranted).toBeGreaterThanOrEqual(2); // virement + réactivation
  }, 30_000);

  it("état réel des agents : circuit ouvert après la rafale, suspendu, puis actif ; « Recommencer » repart propre", async () => {
    const w = await createHelviaWorld();
    const byId = Object.fromEntries(w.steps.map((s) => [s.id, s]));
    for (const id of ["read", "routing", "critical", "authorize", "replay", "wrong-person", "wrong-channel", "burst"]) await byId[id].run();
    expect(w.agentState("agent-scraper")).toBe("circuit_open");
    expect(w.agentState("agent-compta")).toBe("active");
    await byId.suspend.run();
    expect(w.agentState("agent-scraper")).toBe("suspended");
    await byId.release.run();
    expect(w.agentState("agent-scraper")).toBe("active");

    // Recommencer au milieu d'une alerte : le monde suivant ne doit pas hériter du circuit ouvert.
    const w2 = await createHelviaWorld();
    for (const id of ["burst"]) await w2.steps.find((s) => s.id === id)!.run();
    expect(w2.agentState("agent-scraper")).toBe("circuit_open");
    const w3 = await createHelviaWorld();
    expect(w3.agentState("agent-scraper")).toBe("active");
  }, 30_000);
});
