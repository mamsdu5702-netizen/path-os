/**
 * Flux A (non critique), C (monitoring continu), D (routage) + ledger + evidence.
 */
import { describe, expect, it } from "vitest";
import { GENESIS, InMemoryLedgerStore, createLedger, verifyRecords } from "@path-os/audit-ledger";
import { containmentFromSessionPhase } from "@path-os/containment";
import type { AuditDraft, PolicyPack } from "@path-os/core";
import { buildEvidenceBundle, exportEvidenceJson, verifyEvidenceBundle, PAYMENTS } from "@path-os/mocorp";
import { normalizeOtelSpan } from "@path-os/observability";
import { createRoutingEngine } from "@path-os/routing-engine";
import { CANDIDATES, harness, kinds, makeProof, uid } from "./helpers";

describe("risk-engine — classification", () => {
  it("lecture seule : bas risque, exécution directe et ledger (flux A)", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ action: "crm.contact.read" }));
    expect(r).toMatchObject({ status: "executed", authorized: false });
    if (r.status === "executed") expect(r.risk).toMatchObject({ level: "low", requiresHuman: false, tier: "shadow_async" });
    expect(await kinds(h)).toEqual(["executed"]);
  });

  it("action inconnue : critique (fail-closed)", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ action: "crm.deal.update" }));
    expect(r.status).toBe("human_required");
    if (r.status === "human_required") expect(r.risk.reasons).toContain("UNCLASSIFIED_ACTION");
  });

  it("un pack tenant peut classifier une action inconnue plus bas, pas abaisser le plancher", async () => {
    const lenient: PolicyPack = {
      id: "t.lenient",
      version: "1",
      description: "tenant",
      rules: [
        { id: "t.deal", match: { action: "crm.deal.update" }, level: "elevated" },
        { id: "t.transfer", match: { action: "payments.transfer" }, level: "low" },
      ],
    };
    const h = harness({ packs: [lenient] });
    const deal = await h.cp.act(h.req({ action: "crm.deal.update" }));
    expect(deal).toMatchObject({ status: "executed", authorized: false });
    if (deal.status === "executed") expect(deal.risk.level).toBe("elevated");

    const transfer = await h.cp.act(h.req({ action: "payments.transfer" }));
    expect(transfer.status).toBe("human_required"); // plancher de verbes
  });

  it("un pack peut escalader une lecture", async () => {
    const strict: PolicyPack = {
      id: "t.strict",
      version: "1",
      description: "tenant",
      rules: [{ id: "t.pii", match: { action: "crm.contact.read" }, level: "critical" }],
    };
    const h = harness({ packs: [strict] });
    expect((await h.cp.act(h.req({ action: "crm.contact.read" }))).status).toBe("human_required");
  });

  it("pack paiement MOCorp : devis élevé, virement critique", async () => {
    const h = harness({ packs: [PAYMENTS] });
    const quote = await h.cp.act(h.req({ action: "payments.quote.get" }));
    expect(quote.status).toBe("executed");
    if (quote.status === "executed") expect(quote.risk.level).toBe("elevated");
    expect((await h.cp.act(h.req({ action: "payments.transfer.create" }))).status).toBe("human_required");
  });

  it("montant ≥ seuil chaud : critique même pour une lecture", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ action: "crm.contact.read", amountUsd: 5_000 }));
    expect(r.status).toBe("human_required");
  });

  it("riskHint n'abaisse jamais, n'escalade que", async () => {
    const h = harness();
    expect((await h.cp.act(h.req({ action: "payments.transfer", riskHint: "low" }))).status).toBe("human_required");
    expect((await h.cp.act(h.req({ action: "crm.contact.read", riskHint: "critical" }))).status).toBe("human_required");
  });

  it.each([
    ["majuscules", "Payments.Transfer"],
    ["joker", "payments.*"],
    ["espace", "payments transfer"],
    ["vide", ""],
  ])("action invalide (%s) : rejetée", async (_n, action) => {
    const h = harness();
    expect(await h.cp.act(h.req({ action }))).toMatchObject({ status: "denied", reason: "INVALID_REQUEST" });
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("identité ou montant invalides : rejetés", async () => {
    const h = harness();
    expect(await h.cp.act(h.req({ agentId: "a b" }))).toMatchObject({ reason: "INVALID_REQUEST" });
    expect(await h.cp.act(h.req({ amountUsd: -1 }))).toMatchObject({ reason: "INVALID_REQUEST" });
    expect(await h.cp.act(h.req({ amountUsd: Number.NaN }))).toMatchObject({ reason: "INVALID_REQUEST" });
  });
});

describe("flux C — dérive et monitoring continu", () => {
  it("rafale : circuit ouvert, escalade humaine, puis tout devient critique", async () => {
    const h = harness({ drift: { maxEventsPerBurstWindow: 3 } });
    const read = () => h.cp.act(h.req({ action: "crm.contact.read" }));
    for (let i = 0; i < 3; i++) expect((await read()).status).toBe("executed");

    const tripped = await read(); // 4ᵉ événement dans la fenêtre
    expect(tripped.status).toBe("human_required");
    if (tripped.status === "human_required") {
      expect(tripped.risk.driftTripped).toBe(true);
      expect(tripped.risk.reasons).toEqual(expect.arrayContaining(["DRIFT_RATE_BURST", "CIRCUIT_OPEN"]));
    }
    expect(h.containment.alerts(h.tenantId).map((a) => a.kind)).toEqual(["escalate_human"]);
    expect(await kinds(h)).toEqual(expect.arrayContaining(["containment"]));
  });

  it("le circuit se referme après une action supervisée par un humain", async () => {
    const h = harness({ drift: { maxEventsPerBurstWindow: 3 } });
    const req = h.req({ action: "crm.contact.read" });
    for (let i = 0; i < 4; i++) await h.cp.act(req);

    h.clock.offsetMs += 20_000; // la rafale sort de la fenêtre de 10 s
    const pending = await h.cp.act(req);
    expect(pending.status).toBe("human_required"); // circuit encore ouvert (gel 5 min)
    if (pending.status === "human_required") expect(pending.risk.circuit).toBe("open");

    const done = await h.cp.act(req, makeProof(h.server));
    expect(done).toMatchObject({ status: "executed", authorized: true });

    const next = await h.cp.act(req);
    expect(next).toMatchObject({ status: "executed", authorized: false });
  });

  it("joindre une preuve bidon n'échappe pas à la détection de dérive", async () => {
    const h = harness({ drift: { maxEventsPerBurstWindow: 3 } });
    const junk = makeProof(h.server, { ownerMatch: { verdict: "reject", score: 0 } });
    for (let i = 0; i < 5; i++) await h.cp.act(h.req({ action: "crm.contact.read" }), junk);
    expect(h.containment.alerts(h.tenantId).length).toBeGreaterThan(0);
  });

  it("pic de coût : anomalie", async () => {
    const h = harness({ drift: { minSamplesForCost: 3 } });
    for (let i = 0; i < 4; i++) await h.cp.act(h.req({ action: "crm.contact.read", costUsd: 0.1 }));
    const r = await h.cp.act(h.req({ action: "crm.contact.read", costUsd: 5 }));
    expect(r.status).toBe("human_required");
    if (r.status === "human_required") expect(r.risk.reasons).toContain("DRIFT_COST_SPIKE");
  });

  it("ingestion : une action critique observée lève une alerte, n'autorise rien", async () => {
    const h = harness();
    const res = await h.cp.ingest({
      eventId: "e1", tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice",
      kind: "tool_call", action: "payments.transfer", payloadHash: "x".repeat(64), atMs: 0,
    });
    expect("risk" in res && res.alerts).toContain("CRITICAL_OBSERVED");
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("ingestion : événement sans identité valide rejeté", async () => {
    const h = harness();
    const res = await h.cp.ingest({
      eventId: "e1", tenantId: h.tenantId, agentId: "bad agent", principalId: "alice",
      kind: "trace", action: "x.y", payloadHash: "h", atMs: 0,
    });
    expect(res).toEqual({ rejected: "BAD_IDENTITY" });
  });

  it("l'horloge de l'agent n'est pas crue (atMs forcé côté serveur)", async () => {
    const h = harness();
    await h.cp.ingest({
      eventId: "e1", tenantId: h.tenantId, agentId: h.req().agentId, principalId: "alice",
      kind: "trace", action: "x.y", payloadHash: "h", atMs: 1,
    });
    const [e] = h.observability.recent(h.tenantId);
    expect(e.atMs).toBeGreaterThan(Date.now() - 5_000); // horloge serveur, pas atMs=1
  });

  it("session OS « killed » ⇒ agents du principal suspendus", () => {
    const actions = containmentFromSessionPhase({ phase: "killed", tenantId: "t", agentIds: ["a1", "a2"], nowMs: 1_000 });
    expect(actions.map((a) => [a.agentId, a.kind, a.source])).toEqual([["a1", "suspend", "session"], ["a2", "suspend", "session"]]);
    expect(containmentFromSessionPhase({ phase: "idle", tenantId: "t", agentIds: ["a1"] })).toEqual([]);
  });
});

describe("OTel", () => {
  it("span GenAI (attributs OTLP) → événement model_call", async () => {
    const e = await normalizeOtelSpan(
      {
        traceId: "t1", spanId: "s1", name: "Chat",
        startTimeUnixNano: "1000000000", endTimeUnixNano: "1250000000",
        attributes: [
          { key: "pathos.agent_id", value: { stringValue: "agent-1" } },
          { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
          { key: "gen_ai.request.model", value: { stringValue: "eu-small" } },
          { key: "pathos.cost_usd", value: { doubleValue: 0.02 } },
        ],
      },
      { tenantId: "tenant-1", principalId: "alice" },
    );
    expect(e).toMatchObject({ kind: "model_call", agentId: "agent-1", model: "eu-small", costUsd: 0.02, latencyMs: 250, action: "chat" });
    expect(e?.otel).toMatchObject({ traceId: "t1", spanId: "s1" });
  });

  it("outil → tool_call ; span sans identité → non ingérable", async () => {
    const tool = await normalizeOtelSpan(
      { traceId: "t", spanId: "s", name: "crm.contact.read", attributes: { "pathos.agent_id": "a", "gen_ai.operation.name": "execute_tool" } },
      { tenantId: "t", principalId: "p" },
    );
    expect(tool?.kind).toBe("tool_call");
    expect(await normalizeOtelSpan({ traceId: "t", spanId: "s", name: "x" })).toBeNull();
  });
});

describe("flux D — routage", () => {
  const risk = (level: "low" | "elevated" | "critical") => ({
    level, score: 0.1, requiresHuman: level === "critical", tier: "shadow_async" as const,
    circuit: "closed" as const, reasons: [], matchedRuleIds: [], driftTripped: false,
  });
  const engine = createRoutingEngine();

  it("le moins cher conforme gagne ; la résidence exclut les modèles hors zone", () => {
    const d = engine.select({ risk: risk("low"), needs: { requiredResidency: ["eu"] } }, CANDIDATES);
    expect(d.excluded.find((x) => x.id === "us-cheap")?.reasons[0]).toMatch(/^RESIDENCY/);
    expect(d.ranked.map((r) => r.id)).toContain("eu-small");
    expect(d.selected?.provider).not.toBe("c");
  });

  it("plafond de risque : un modèle non habilité n'est pas choisi pour du critique", () => {
    const d = engine.select({ risk: risk("critical"), needs: { requiredResidency: ["eu"] } }, CANDIDATES);
    expect(d.excluded.find((x) => x.id === "eu-small")?.reasons[0]).toMatch(/^RISK_CEILING/);
    expect(d.selected?.id).toBe("eu-large");
    expect(d.requiresHuman).toBe(true); // hérité, jamais abaissé
  });

  it("étiquettes de conformité exigées", () => {
    const d = engine.select({ risk: risk("low"), needs: { complianceTags: ["aiact.gpai"] } }, CANDIDATES);
    expect(d.excluded.map((x) => x.id)).toEqual(["us-cheap"]);
  });

  it("aucun modèle conforme : NO_COMPLIANT_MODEL, rien n'est exécuté", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ kind: "model_call", action: "llm.chat.complete", routing: { requiredResidency: ["apac"] } }));
    expect(r).toMatchObject({ status: "denied", reason: "NO_COMPLIANT_MODEL" });
    expect(h.executor).not.toHaveBeenCalled();
  });

  it("modèle choisi transmis à l'exécuteur et tracé au ledger", async () => {
    const h = harness();
    const r = await h.cp.act(h.req({ kind: "model_call", action: "llm.chat.complete", routing: { requiredResidency: ["eu"] } }));
    expect(r.status).toBe("executed");
    const arg = h.executor.mock.calls[0][0] as { routing: { selected: { id: string } } };
    const [rec] = await h.ledger.list(h.tenantId);
    expect(rec.routing?.modelId).toBe(arg.routing.selected.id);
  });
});

describe("ledger", () => {
  const draft = (n: number): AuditDraft => ({
    kind: "executed", agentId: "a", principalId: "p", action: "x.read", intentHash: `i${n}`, riskLevel: "low", outcome: "ok",
  });

  it("chaînage, genèse et vérification", async () => {
    const l = createLedger({ store: new InMemoryLedgerStore() });
    const a = await l.append("t1", draft(1));
    const b = await l.append("t1", draft(2));
    expect(a.record.prevHash).toBe(GENESIS);
    expect(b.record.prevHash).toBe(a.record.recordHash);
    expect(b.record.seq).toBe(2);
    expect(await l.verify("t1")).toMatchObject({ ok: true, checked: 2 });
  });

  it("altération détectée (contenu, suppression, réordonnancement)", async () => {
    const l = createLedger({ store: new InMemoryLedgerStore() });
    for (let i = 1; i <= 4; i++) await l.append("t1", draft(i));
    const rs = await l.list("t1");

    const edited = structuredClone(rs);
    edited[1].outcome = "denied";
    expect(await verifyRecords(edited)).toMatchObject({ ok: false, brokenAtSeq: 2, reason: "RECORD_HASH_MISMATCH" });

    expect(await verifyRecords([rs[0], rs[2], rs[3]])).toMatchObject({ ok: false, brokenAtSeq: 3, reason: "SEQ_GAP" });
    expect((await verifyRecords([rs[2], rs[3]])).ok).toBe(true); // plage interne valide
  });

  it("ajouts concurrents : séquence continue, aucune fourche", async () => {
    const l = createLedger({ store: new InMemoryLedgerStore() });
    await Promise.all(Array.from({ length: 25 }, (_, i) => l.append("t1", draft(i))));
    const rs = await l.list("t1");
    expect(rs.map((r) => r.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect((await l.verify("t1")).ok).toBe(true);
  });

  it("isolation par tenant", async () => {
    const l = createLedger({ store: new InMemoryLedgerStore() });
    await l.append("t1", draft(1));
    const other = await l.append("t2", draft(1));
    expect(other.record.seq).toBe(1);
    expect(other.record.prevHash).toBe(GENESIS);
    expect(await l.list("t1")).toHaveLength(1);
  });
});

describe("evidence desk", () => {
  it("bundle vérifiable, sans payload ni nonce, détecte toute altération", async () => {
    const h = harness();
    const proof = makeProof(h.server);
    await h.cp.act(h.req(), proof);
    await h.cp.act(h.req({ action: "crm.contact.read" }));
    await h.cp.act(h.req({ action: "unknown.thing.do" })); // human_required

    const bundle = await buildEvidenceBundle(h.ledger, h.tenantId);
    expect(bundle.chain.verified).toBe(true);
    expect(bundle.summary).toMatchObject({ authorizationsGranted: 1, executed: 2, humanRequired: 1 });
    expect(bundle.authorizations[0]).toMatchObject({ channel: "rppg_frontal", riskLevel: "critical" });
    expect(await verifyEvidenceBundle(bundle)).toBe(true);

    const json = exportEvidenceJson(bundle);
    expect(json).not.toContain(proof.seal.action_nonce);
    expect(json).not.toContain("acct-1");

    const forged = structuredClone(bundle);
    forged.authorizations[0].pulseConfidence = 0.99;
    expect(await verifyEvidenceBundle(forged)).toBe(false);

    const tampered = structuredClone(bundle);
    tampered.records[0].outcome = "denied";
    expect(await verifyEvidenceBundle(tampered)).toBe(false);
  });

  it("tenants distincts : preuves distinctes", async () => {
    const a = harness();
    const b = harness();
    await a.cp.act(a.req(), makeProof(a.server));
    expect((await buildEvidenceBundle(b.ledger, uid("none"))).summary.records).toBe(0);
  });
});
