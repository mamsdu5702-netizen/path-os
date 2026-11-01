/**
 * Flux B — le cœur : aucune action critique sans preuve HEMO.
 */
import { describe, expect, it } from "vitest";
import { InMemoryLedgerStore } from "@path-os/audit-ledger";
import { harness, kinds, makeProof } from "./helpers";

describe("flux B — action critique", () => {
  it("sans preuve : human_required, aucun effet, aucun appel au serveur", async () => {
    const h = harness();
    const r = await h.cp.act(h.req());
    expect(r.status).toBe("human_required");
    if (r.status !== "human_required") return;
    expect(r.risk.level).toBe("critical");
    expect(r.gateAction).toBe("living_gate.generic");
    expect(r.channels).toEqual({ phone: "apex_rear", computer: "rppg_frontal" });
    expect(h.executor).not.toHaveBeenCalled();
    expect(h.server.issueCalls).toBe(0);
    expect(await kinds(h)).toEqual(["human_required"]);
  });

  it("avec preuve valide : exécution, jeton transmis, ledger opposable sans donnée brute", async () => {
    const h = harness();
    const proof = makeProof(h.server);
    const r = await h.cp.act(h.req(), proof);

    expect(r.status).toBe("executed");
    if (r.status !== "executed") return;
    expect(r.authorized).toBe(true);
    expect(h.executor).toHaveBeenCalledTimes(1);
    const arg = h.executor.mock.calls[0][0] as { authz: { production: boolean; scope: string } | null; payload: unknown };
    expect(arg.authz?.production).toBe(true);
    expect(arg.authz?.scope.startsWith("pathos:")).toBe(true);
    expect(arg.payload).toEqual({ to: "acct-1", amount: 10 });

    expect(await kinds(h)).toEqual(["authorization_granted", "executed"]);
    expect((await h.ledger.verify(h.tenantId)).ok).toBe(true);
    expect(h.anchor.calls).toBe(1);

    const dump = JSON.stringify(await h.ledger.list(h.tenantId));
    expect(dump).not.toContain(proof.seal.action_nonce); // empreinte seulement
    expect(dump).not.toContain("acct-1"); // payload jamais stocké
  });

  it("nonce rejoué : refusé, exécuteur appelé une seule fois", async () => {
    const h = harness();
    const proof = makeProof(h.server);
    expect((await h.cp.act(h.req(), proof)).status).toBe("executed");

    const again = await h.cp.act(h.req(), proof);
    expect(again.status).toBe("denied");
    if (again.status === "denied") {
      expect(again.reason).toBe("AUTHORIZATION_REFUSED");
      expect(again.detail).toContain("CHALLENGE_UNKNOWN_EXPIRED_OR_USED");
    }
    expect(h.executor).toHaveBeenCalledTimes(1);
  });

  it("nonce inventé par le client (non tiré par le serveur) : refusé", async () => {
    const h = harness();
    const proof = makeProof(h.server);
    proof.seal.action_nonce = "client-chosen-nonce-0123456789";
    const r = await h.cp.act(h.req(), proof);
    expect(r.status).toBe("denied");
    expect(h.executor).not.toHaveBeenCalled();
  });

  describe("canal croisé", () => {
    it("téléphone avec canal frontal : refus avant tout appel serveur", async () => {
      const h = harness();
      const r = await h.cp.act(h.req(), makeProof(h.server, { deviceClass: "phone", channel: "rppg_frontal", enrolledChannel: "rppg_frontal" }));
      expect(r).toMatchObject({ status: "denied", reason: "HEMO_REFUSED", detail: "CHANNEL_MISMATCH" });
      expect(h.server.issueCalls).toBe(0);
      expect(h.executor).not.toHaveBeenCalled();
    });

    it("ordinateur avec canal Apex arrière : refus", async () => {
      const h = harness();
      const r = await h.cp.act(h.req(), makeProof(h.server, { deviceClass: "computer", channel: "apex_rear", enrolledChannel: "apex_rear" }));
      expect(r).toMatchObject({ reason: "HEMO_REFUSED", detail: "CHANNEL_MISMATCH" });
    });

    it("capture sur un canal, enrôlement sur l'autre : refus (jamais de comparaison cross-canal)", async () => {
      const h = harness();
      const r = await h.cp.act(h.req(), makeProof(h.server, { deviceClass: "phone", channel: "apex_rear", enrolledChannel: "rppg_frontal" }));
      expect(r).toMatchObject({ reason: "HEMO_REFUSED", detail: "ENROLLED_CHANNEL_MISMATCH" });
      expect(h.server.issueCalls).toBe(0);
    });

    it("téléphone + Apex enrôlé sur Apex : accepté", async () => {
      const h = harness();
      const r = await h.cp.act(h.req(), makeProof(h.server, { deviceClass: "phone", channel: "apex_rear", enrolledChannel: "apex_rear" }));
      expect(r.status).toBe("executed");
    });
  });

  describe("pré-contrôles HEMO", () => {
    const cases: Array<[string, (h: ReturnType<typeof harness>) => ReturnType<typeof makeProof>, string]> = [
      ["propriétaire non reconnu", (h) => makeProof(h.server, { ownerMatch: { verdict: "reject", score: 0.3 } }), "OWNER_NOT_MATCHED"],
      ["aucun propriétaire enrôlé", (h) => makeProof(h.server, { ownerMatch: { verdict: "no_owner", score: 0 } }), "OWNER_NOT_MATCHED"],
      ["autre principal", (h) => makeProof(h.server, { principalId: "mallory" }), "PRINCIPAL_MISMATCH"],
      ["scellé périmé", (h) => makeProof(h.server, { seal: { action_seal_ms: Date.now() - 61_000 } }), "SEAL_EXPIRED"],
      ["scellé du futur", (h) => makeProof(h.server, { seal: { action_seal_ms: Date.now() + 30_000 } }), "SEAL_EXPIRED"],
      ["vivacité non vérifiée", (h) => makeProof(h.server, { seal: { liveness_verified: false } }), "LIVENESS_REQUIRED"],
      ["confiance pulsatile basse", (h) => makeProof(h.server, { seal: { pulse_confidence: 0.9 } }), "PULSE_CONFIDENCE_LOW"],
      ["fusion basse", (h) => makeProof(h.server, { seal: { fusion_score: 0.6 } }), "FUSION_LOW"],
      ["sel d'entropie court", (h) => makeProof(h.server, { seal: { entropy_salt: "short" } }), "ENTROPY_SALT_SHORT"],
      ["preuve optique absente", (h) => makeProof(h.server, { seal: { fusion_streams: [{ key: "rppg", score: 0, weight: 1, available: false }] } }), "OPTICAL_EVIDENCE_MISSING"],
      ["scellé produit pour une autre action", (h) => makeProof(h.server, { seal: { action: "deposit_init" } }), "SEAL_ACTION_MISMATCH"],
    ];
    it.each(cases)("%s ⇒ refus %s", async (_n, build, expected) => {
      const h = harness();
      const r = await h.cp.act(h.req(), build(h));
      expect(r).toMatchObject({ status: "denied", reason: "HEMO_REFUSED", detail: expected });
      expect(h.executor).not.toHaveBeenCalled();
      expect(h.server.issueCalls).toBe(0);
      expect(await kinds(h)).toEqual(["authorization_denied"]);
    });
  });

  describe("autorisation Living Gate", () => {
    it("attestation démo : refusée", async () => {
      const h = harness();
      h.server.demo = true;
      const r = await h.cp.act(h.req(), makeProof(h.server));
      expect(r).toMatchObject({ status: "denied", reason: "AUTHORIZATION_REFUSED", detail: "DEMO_ATTESTATION_REFUSED" });
      expect(h.executor).not.toHaveBeenCalled();
    });

    it("jeton lié à un autre scope que l'intention : refusé", async () => {
      const h = harness();
      h.server.forceVaultId = "pathos:autre-intention";
      const r = await h.cp.act(h.req(), makeProof(h.server));
      expect(r).toMatchObject({ status: "denied", reason: "AUTHORIZATION_REFUSED", detail: "SCOPE_MISMATCH" });
      expect(h.executor).not.toHaveBeenCalled();
    });
  });

  describe("audit opposable obligatoire", () => {
    it("ancre serveur en échec + stockage non durable : pas d'exécution", async () => {
      const h = harness({ anchorOk: false });
      const r = await h.cp.act(h.req(), makeProof(h.server));
      expect(r).toMatchObject({ status: "denied", reason: "LEDGER_UNAVAILABLE", detail: "AUTHORIZATION_NOT_OPPOSABLE" });
      expect(h.executor).not.toHaveBeenCalled();
      expect(await kinds(h)).toEqual(["authorization_granted", "authorization_unanchored"]);
    });

    it("stockage durable : exécution possible sans ancre", async () => {
      const store = Object.assign(new InMemoryLedgerStore(), { durable: true });
      const h = harness({ anchorOk: false, store });
      expect((await h.cp.act(h.req(), makeProof(h.server))).status).toBe("executed");
    });

    it("requireOpposableAudit=false (dev explicite) : exécution", async () => {
      const h = harness({ anchorOk: false, deps: { requireOpposableAudit: false } });
      expect((await h.cp.act(h.req(), makeProof(h.server))).status).toBe("executed");
    });

    it("ledger en panne : aucune exécution", async () => {
      const store = new InMemoryLedgerStore();
      store.append = async () => {
        throw new Error("down");
      };
      const h = harness({ store });
      const r = await h.cp.act(h.req(), makeProof(h.server));
      expect(r).toMatchObject({ status: "denied", reason: "LEDGER_UNAVAILABLE" });
      expect(h.executor).not.toHaveBeenCalled();
    });
  });

  it("échec de l'exécuteur après autorisation : tracé, jeton non réutilisable", async () => {
    const h = harness();
    h.executor.mockRejectedValueOnce(new Error("boom"));
    const proof = makeProof(h.server);
    const r = await h.cp.act(h.req(), proof);
    expect(r).toMatchObject({ status: "failed", authorized: true });
    expect(await kinds(h)).toEqual(["authorization_granted", "execution_failed"]);
    expect((await h.cp.act(h.req(), proof)).status).toBe("denied");
  });

  it("la preuve n'est jamais requise pour une action non critique (flux A) et n'est pas consommée", async () => {
    const h = harness();
    const proof = makeProof(h.server);
    const r = await h.cp.act(h.req({ action: "crm.contact.read", payload: { id: 1 } }), proof);
    expect(r).toMatchObject({ status: "executed", authorized: false });
    expect(h.server.issueCalls).toBe(0);
  });
});

describe("physique — interfaces uniquement", () => {
  it("par défaut : refusé sans même solliciter l'humain", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ kind: "physical_command", action: "physical.move_arm", payload: { zoneId: "z1" } }));
    expect(r).toMatchObject({ status: "denied", reason: "PHYSICAL_EXECUTION_NOT_VALIDATED" });
    expect(await kinds(h)).toEqual(["physical_refused"]);
  });

  it("refusé même avec une preuve HEMO valide tant que rien n'est activé", async () => {
    const h = harness();
    const r = await h.cp.act(
      h.req({ kind: "physical_command", action: "physical.move_arm", payload: {} }),
      makeProof(h.server),
    );
    expect(r).toMatchObject({ reason: "PHYSICAL_EXECUTION_NOT_VALIDATED" });
    expect(h.server.issueCalls).toBe(0);
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("activé explicitement : preuve HEMO requise puis exécuteur physique dédié", async () => {
    const physical = { enabled: true, executor: async () => ({ moved: true }) };
    const h = harness({ deps: { physical } });
    const req = h.req({ kind: "physical_command", action: "physical.move_arm", payload: { zoneId: "z1" } });
    expect((await h.cp.act(req)).status).toBe("human_required");
    const r = await h.cp.act(req, makeProof(h.server));
    expect(r).toMatchObject({ status: "executed", output: { moved: true } });
    expect(h.executor).not.toHaveBeenCalled();
  });
});

describe("containment", () => {
  it("restreindre est libre ; l'agent bloqué n'exécute plus rien", async () => {
    const h = harness();
    await h.cp.restrict({ tenantId: h.tenantId, agentId: h.req().agentId, kind: "block", reason: "SUSPECT" });
    const r = await h.cp.act(h.req({ action: "crm.contact.read" }));
    expect(r).toMatchObject({ status: "blocked", containmentKind: "block" });
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("lever un blocage exige HEMO (flux B), puis l'agent redevient actif", async () => {
    const h = harness();
    const agentId = h.req().agentId;
    await h.cp.restrict({ tenantId: h.tenantId, agentId, kind: "block", reason: "SUSPECT" });

    const input = { tenantId: h.tenantId, principalId: "alice", targetAgentId: agentId };
    const pending = await h.cp.releaseAgent(input);
    expect(pending.status).toBe("human_required");
    expect(h.containment.status(h.tenantId, agentId).state).toBe("blocked");

    const bad = await h.cp.releaseAgent(input, makeProof(h.server, { ownerMatch: { verdict: "reject", score: 0.2 } }));
    expect(bad.status).toBe("denied");
    expect(h.containment.status(h.tenantId, agentId).state).toBe("blocked");

    const ok = await h.cp.releaseAgent(input, makeProof(h.server));
    expect(ok.status).toBe("executed");
    expect(h.containment.status(h.tenantId, agentId).state).toBe("active");
    expect((await h.cp.act(h.req({ action: "crm.contact.read" }))).status).toBe("executed");
  });
});
