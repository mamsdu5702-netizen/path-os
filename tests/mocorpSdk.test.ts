/**
 * MOCorp (tenancy / policy packs), SDK, HEMO depuis capture, adaptateur physique.
 */
import { describe, expect, it, vi } from "vitest";
import {
  InMemoryTenantRegistry,
  POLICY_PACK_CATALOG,
  createAdmission,
  createPacksFor,
  createQuotaMeter,
  deriveUsage,
  hashApiKey,
  resolveTenant,
  type Tenant,
} from "@path-os/mocorp";
import { hemoProofFromCapture, verifyHemoProof } from "@path-os/hemo-core";
import { containmentFromRobotLock, containmentFromSafety, physicalIntentToRequest } from "@path-os/physical-adapter";
import type { RobotCommand, SafetyDecision } from "../ports/contracts";
import { createPathOs } from "../sdk";
import { FakeLivingGateServer, makeProof, makeSeal, uid } from "./helpers";

async function registry(extra: Partial<Tenant> = {}) {
  const key = "path_sk_" + uid("key");
  const tenant: Tenant = {
    id: uid("acme"), name: "ACME", status: "active",
    policyPackIds: ["mocorp.vertical.payments"], quotas: { eventsPerMinute: 3 },
    apiKeyHashes: [await hashApiKey(key)], ...extra,
  };
  return { key, tenant, reg: new InMemoryTenantRegistry([tenant]) };
}

describe("MOCorp — tenancy", () => {
  it("clé API → tenant ; clé inconnue ou tenant suspendu → rien", async () => {
    const { key, tenant, reg } = await registry();
    expect((await resolveTenant(reg, key))?.id).toBe(tenant.id);
    expect(await resolveTenant(reg, "path_sk_unknown")).toBeNull();
    expect(await resolveTenant(reg, "")).toBeNull();
    const suspended = await registry({ status: "suspended" });
    expect(await resolveTenant(suspended.reg, suspended.key)).toBeNull();
  });

  it("admission : tenant inconnu, suspendu, quota", async () => {
    const { tenant, reg } = await registry();
    const admit = createAdmission({ registry: reg, meter: createQuotaMeter() });
    const who = { tenantId: tenant.id, agentId: "a", principalId: "p" };
    for (let i = 0; i < 3; i++) expect((await admit(who)).ok).toBe(true);
    expect(await admit(who)).toEqual({ ok: false, reason: "QUOTA_EXCEEDED" });
    expect(await admit({ ...who, tenantId: "nope" })).toEqual({ ok: false, reason: "UNKNOWN_TENANT" });
    const s = await registry({ status: "suspended" });
    expect(await createAdmission({ registry: s.reg })({ ...who, tenantId: s.tenant.id })).toEqual({ ok: false, reason: "TENANT_SUSPENDED" });
  });

  it("quota : la fenêtre glisse", () => {
    let t = 0;
    const m = createQuotaMeter(() => t);
    expect(m.allow("x", 1)).toBe(true);
    expect(m.allow("x", 1)).toBe(false);
    t = 61_000;
    expect(m.allow("x", 1)).toBe(true);
  });

  it("packs du tenant depuis le catalogue ; ids inconnus ignorés", async () => {
    const { tenant, reg } = await registry({ policyPackIds: ["mocorp.vertical.payments", "n.existe.pas"] });
    const packs = await createPacksFor({ registry: reg })(tenant.id);
    expect(packs.map((p) => p.id)).toEqual(["mocorp.vertical.payments"]);
    expect(Object.keys(POLICY_PACK_CATALOG)).toContain("mocorp.ai-act.human-oversight");
  });

  it("billing : mesures dérivées du ledger, sans tarif", () => {
    const base = { seq: 1, tenantId: "t", prevHash: "g", recordHash: "h", atMs: 1, agentId: "a", principalId: "p", action: "x", intentHash: "i", riskLevel: "low" as const, outcome: "ok" as const };
    expect(deriveUsage({ ...base, kind: "authorization_granted" }).map((u) => u.meter)).toEqual(["critical_authorizations"]);
    expect(deriveUsage({ ...base, kind: "executed", routing: { modelId: "m", reason: "r" } }).map((u) => u.meter)).toEqual(["events", "routed_calls"]);
    expect(deriveUsage({ ...base, kind: "denied" })).toEqual([]);
  });
});

describe("SDK — createPathOs", () => {
  async function sdk(over: Partial<Parameters<typeof createPathOs>[0]> = {}) {
    const { key, tenant, reg } = await registry({ quotas: { eventsPerMinute: 100 } });
    const server = new FakeLivingGateServer();
    const executor = vi.fn(async () => "ok");
    const pathOs = createPathOs({
      tenant: { apiKey: key, registry: reg },
      executor, gate: server, anchor: null, requireOpposableAudit: false, ...over,
    });
    return { pathOs, server, executor, tenant, reg, key };
  }

  it("flux complet : human_required → preuve → exécution, preuves exportables", async () => {
    const { pathOs, server, executor, tenant } = await sdk();
    const input = { agentId: uid("agent"), principalId: "alice", action: "payments.transfer.create", payload: { n: 1 } };

    const first = await pathOs.act(input);
    expect(first.status).toBe("human_required");
    const done = await pathOs.act(input, makeProof(server));
    expect(done).toMatchObject({ status: "executed", authorized: true });
    expect(executor).toHaveBeenCalledTimes(1);

    expect((await pathOs.verifyLedger())?.ok).toBe(true);
    const bundle = await pathOs.evidence();
    expect(bundle?.tenantId).toBe(tenant.id);
    expect(bundle?.summary.authorizationsGranted).toBe(1);
  });

  it("le tenant vient de la clé API : un tenantId fourni par l'appelant est ignoré", async () => {
    const { pathOs, tenant } = await sdk();
    const r = await pathOs.act({ agentId: uid("a"), principalId: "alice", action: "crm.contact.read", tenantId: "autre-tenant" } as never);
    expect(r.status).toBe("executed");
    expect((await pathOs.evidence())?.tenantId).toBe(tenant.id);
  });

  it("clé API invalide : tout est refusé", async () => {
    const { reg } = await sdk();
    const bad = createPathOs({ tenant: { apiKey: "path_sk_bad", registry: reg }, executor: async () => 1, anchor: null });
    expect(await bad.act({ agentId: "a", principalId: "p", action: "crm.contact.read" })).toMatchObject({ status: "denied", detail: "INVALID_API_KEY" });
    expect(await bad.ingestSpan({ traceId: "t", spanId: "s", name: "x" })).toEqual({ rejected: "INVALID_API_KEY" });
    expect(await bad.verifyLedger()).toBeNull();
  });

  it("quota dépassé : refus d'admission", async () => {
    const { key, reg } = await registry({ quotas: { eventsPerMinute: 2 } });
    const pathOs = createPathOs({ tenant: { apiKey: key, registry: reg }, executor: async () => 1, anchor: null });
    const input = { agentId: uid("a"), principalId: "p", action: "crm.contact.read" };
    await pathOs.act(input);
    await pathOs.act(input);
    expect(await pathOs.act(input)).toMatchObject({ status: "denied", reason: "ADMISSION_REFUSED", detail: "QUOTA_EXCEEDED" });
  });

  it("mode mono-tenant : packs fournis par la config", async () => {
    const executor = vi.fn(async () => 1);
    const pathOs = createPathOs({
      tenant: { tenantId: uid("solo"), policyPacks: [POLICY_PACK_CATALOG["mocorp.vertical.health-access"]] },
      executor, anchor: null,
    });
    const r = await pathOs.act({ agentId: uid("a"), principalId: "p", action: "health.record.read.summary" });
    expect(r.status).toBe("executed");
    if (r.status === "executed") expect(r.risk.level).toBe("elevated");
  });

  it("ingestSpan : le tenant de la clé écrase celui du span ; span anonyme rejeté", async () => {
    const { pathOs } = await sdk();
    const ok = await pathOs.ingestSpan(
      { traceId: "t", spanId: "s", name: "crm.contact.read", attributes: { "pathos.agent_id": uid("a"), "pathos.tenant_id": "victime" } },
      { principalId: "alice" },
    );
    expect("risk" in ok).toBe(true);
    expect(pathOs.observability.recent("victime")).toHaveLength(0);
    expect(await pathOs.ingestSpan({ traceId: "t", spanId: "s", name: "x" })).toEqual({ rejected: "UNATTRIBUTABLE_SPAN" });
  });

  it("restrict puis releaseAgent exigent le bon flux", async () => {
    const { pathOs, server } = await sdk();
    const agentId = uid("a");
    await pathOs.restrict({ agentId, kind: "suspend", reason: "TEST" });
    expect(await pathOs.act({ agentId, principalId: "alice", action: "crm.contact.read" })).toMatchObject({ status: "blocked" });
    expect((await pathOs.releaseAgent({ principalId: "alice", targetAgentId: agentId })).status).toBe("human_required");
    expect((await pathOs.releaseAgent({ principalId: "alice", targetAgentId: agentId }, makeProof(server))).status).toBe("executed");
    expect((await pathOs.act({ agentId, principalId: "alice", action: "crm.contact.read" })).status).toBe("executed");
  });
});

describe("HEMO — depuis une capture", () => {
  it("sans propriétaire enrôlé ni sonde : verdict non « unlock » ⇒ refus", () => {
    const server = new FakeLivingGateServer();
    const proof = hemoProofFromCapture({
      principalId: "alice", deviceClass: "computer", channel: "rppg_frontal", enrolledChannel: "rppg_frontal",
      seal: makeSeal(server.draw()),
    });
    expect(proof.ownerMatch.verdict).toBe("no_owner");
    expect(verifyHemoProof(proof, { principalId: "alice" })).toEqual({ ok: false, reason: "OWNER_NOT_MATCHED" });
  });
});

describe("physical-adapter", () => {
  it("commande → ActRequest physical_command ; verbe invalide rejeté", () => {
    const r = physicalIntentToRequest({ agentId: "cobot-1", command: "move_arm", zoneId: "z1", params: { speed: 0.2 } }, { tenantId: "t", principalId: "p" });
    expect(r).toMatchObject({ kind: "physical_command", action: "physical.move_arm", agentId: "cobot-1" });
    expect(physicalIntentToRequest({ agentId: "c", command: "Move Arm; rm", zoneId: "z" }, { tenantId: "t", principalId: "p" })).toBeNull();
  });

  const cmd = (o: Partial<RobotCommand>): RobotCommand => ({
    state: "operational", speedScale: 1, torqueEnabled: true, safeStop: false, emergencyStop: false,
    ownerPresent: true, msSinceOwnerProof: 0, reason: "ok", at: 1, ...o,
  });

  it("Owner Lock : arrêt de sécurité, urgence ou révocation ⇒ gel ; nominal ⇒ rien", () => {
    expect(containmentFromRobotLock("t", "r1", cmd({}))).toBeNull();
    expect(containmentFromRobotLock("t", "r1", cmd({ state: "revoked", reason: "foreign_pulse" }))).toMatchObject({ kind: "freeze_physical", source: "physical" });
    expect(containmentFromRobotLock("t", "r1", cmd({ emergencyStop: true }))?.kind).toBe("freeze_physical");
    expect(containmentFromRobotLock("t", "r1", cmd({ state: "safe_stop", safeStop: true }))?.kind).toBe("freeze_physical");
  });

  it("zone de sécurité : stop ⇒ gel", () => {
    const d = (stop: boolean): SafetyDecision => ({ zone: "danger", subject: "living_human", distanceMm: 300, separationMm: 800, speedScale: stop ? 0 : 0.5, stop, reason: "", at: 5 });
    expect(containmentFromSafety("t", "r1", d(true))).toMatchObject({ kind: "freeze_physical" });
    expect(containmentFromSafety("t", "r1", d(false))).toBeNull();
  });
});
