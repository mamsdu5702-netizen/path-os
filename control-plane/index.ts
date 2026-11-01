/**
 * PATH-OS control plane — orchestration des flux.
 *
 *  A  non critique : Gateway → Risk(faible) → Routing → Exécution → Ledger
 *  B  critique     : Gateway → Risk(critique) → challenge humain → HEMO →
 *                    Authorization (jeton) → Ledger → Exécution → Ledger
 *  C  monitoring   : événements → Ingestion → scoring → dérive → containment
 *  D  routage      : Routing Engine (perf, coût, conformité, besoin HEMO)
 *
 * Invariants (testés dans tests/path-os) :
 *  1. exécuteur jamais appelé sur critique sans jeton produit par Living Gate ;
 *  2. attestation démo, canal croisé, propriétaire non reconnu, scellé périmé
 *     ou nonce rejoué (refus serveur) ⇒ aucun effet ;
 *  3. pas d'enregistrement d'autorisation opposable ⇒ pas d'exécution ;
 *  4. restreindre ne demande rien, lever un confinement exige HEMO ;
 *  5. commande physique refusée tant qu'aucun exécuteur physique validé n'est
 *     explicitement activé.
 *
 * Aucun état de confiance n'est tenu ici : nonces et anti-rejeu sont serveur.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { AuthorizationService } from "../authorization";
import type { Containment } from "../containment";
import { hashPayload, intentHashOf, randomId, sha256Hex } from "../core/hash";
import type {
  ActRequest,
  ActResult,
  AgentEvent,
  AuditDraft,
  AuditRecord,
  AuthzToken,
  ContainmentAction,
  Executor,
  HemoProof,
  ModelCandidate,
  RiskDecision,
  RoutingDecision,
} from "../core/types";
import type { HemoCore } from "../hemo-core";
import type { Ledger } from "../audit-ledger";
import type { Mandate, MandateFrame } from "../core/types";
import { createMandateService, InMemoryMandateStore, type MandateService } from "../mandate";
import type { RadioLeaseService } from "../radio-lease";
import type { Observability } from "../observability";
import type { RiskContext, RiskEngine } from "../risk-engine";
import type { RoutingEngine } from "../routing-engine";

export type Admission = (req: {
  tenantId: string;
  agentId: string;
  principalId: string;
}) => Promise<{ ok: true } | { ok: false; reason: string }>;

export interface ControlPlaneDeps {
  observability: Observability;
  risk: RiskEngine;
  routing: RoutingEngine;
  candidates: ModelCandidate[];
  hemo: HemoCore;
  authorization: AuthorizationService;
  ledger: Ledger;
  containment: Containment;
  executor: Executor;
  /** Hook MOCorp : tenant valide, quotas… */
  admission?: Admission;
  riskContextFor?: (event: AgentEvent) => RiskContext;
  /** Désactivé par défaut. Exige un exécuteur physique validé. */
  physical?: { enabled: boolean; executor?: Executor };
  /**
   * Une autorisation critique doit être scellée côté serveur (ancre) ou
   * stockée durablement avant d'exécuter. Défaut : true.
   */
  requireOpposableAudit?: boolean;
  now?: () => number;
  /** Absent = flux historique (jeton par action). Présent = CMB obligatoire si `requireMandate`. */
  mandates?: MandateService;
  /** Si true, toute action sans mandateId est refusée. Défaut : false. */
  requireMandate?: boolean;
  /** Bail Wi‑Fi / CSI : ouvert à la connexion, exigé sur tout acte critique si `requireRadio`. */
  radio?: RadioLeaseService;
  /** Défaut : false. La démo Helvia l'active avec un bail simulé. */
  requireRadio?: boolean;
}

const ID_RE = /^[A-Za-z0-9_.:@-]{1,128}$/;
const ACTION_RE = /^[a-z0-9][a-z0-9_.:-]{0,127}$/;

export interface IngestResult {
  risk: RiskDecision;
  alerts: string[];
}

export function createControlPlane(deps: ControlPlaneDeps) {
  const now = deps.now ?? Date.now;
  const requireOpposable = deps.requireOpposableAudit !== false;
  const mandates = deps.mandates ?? createMandateService(new InMemoryMandateStore());
  const requireMandate = deps.requireMandate === true;
  const requireRadio = deps.requireRadio === true;

  function radioDenied(reason: string): ActResult {
    return { status: "denied", reason: "RADIO_REFUSED", detail: reason };
  }

  function checkRadio(principalId: string, tenantId: string, opticalBpm?: number): ActResult | null {
    if (!requireRadio) return null;
    if (!deps.radio) return radioDenied("RADIO_LEASE_ABSENT");
    const r = deps.radio.check({ tenantId, principalId, opticalBpm }, now());
    return r.ok ? null : radioDenied(r.reason);
  }

  function invalid(r: Pick<ActRequest, "tenantId" | "agentId" | "principalId" | "action" | "amountUsd">): string | null {
    if (![r.tenantId, r.agentId, r.principalId].every((v) => typeof v === "string" && ID_RE.test(v))) return "BAD_IDENTITY";
    if (typeof r.action !== "string" || !ACTION_RE.test(r.action)) return "BAD_ACTION";
    if (r.amountUsd !== undefined && !(Number.isFinite(r.amountUsd) && r.amountUsd >= 0)) return "BAD_AMOUNT";
    return null;
  }

  async function rec(
    event: Pick<AgentEvent, "tenantId" | "agentId" | "principalId" | "action">,
    intentHash: string,
    kind: AuditDraft["kind"],
    outcome: AuditDraft["outcome"],
    risk: RiskDecision | null,
    extra: Partial<AuditDraft> = {},
  ): Promise<{ record: AuditRecord; anchored: boolean } | null> {
    try {
      return await deps.ledger.append(event.tenantId, {
        kind,
        agentId: event.agentId,
        principalId: event.principalId,
        action: event.action,
        intentHash,
        riskLevel: risk?.level ?? "critical",
        outcome,
        ...extra,
      });
    } catch {
      return null;
    }
  }

  async function contain(
    event: AgentEvent,
    intentHash: string,
    risk: RiskDecision,
    actions: Array<Pick<ContainmentAction, "kind" | "reason" | "source" | "untilMs">>,
  ) {
    for (const a of actions) {
      deps.containment.apply({ ...a, tenantId: event.tenantId, agentId: event.agentId, atMs: now() });
      await rec(event, intentHash, "containment", "ok", risk, { reason: a.reason, containment: { kind: a.kind } });
    }
  }

  async function buildEvent(req: ActRequest): Promise<{ event: AgentEvent; intentHash: string }> {
    const payloadHash = await hashPayload(req.payload);
    const event: AgentEvent = {
      eventId: randomId(),
      tenantId: req.tenantId,
      agentId: req.agentId,
      principalId: req.principalId,
      kind: req.kind ?? "tool_call",
      action: req.action,
      payloadHash,
      amountUsd: req.amountUsd,
      costUsd: req.costUsd,
      latencyMs: req.latencyMs,
      model: req.model,
      dataRegion: req.dataRegion,
      atMs: now(), // l'horloge serveur fait foi, pas celle de l'agent
      riskHint: req.riskHint,
      otel: req.otel,
    };
    const intentHash = await intentHashOf({
      tenantId: req.tenantId,
      agentId: req.agentId,
      principalId: req.principalId,
      action: req.action,
      payloadHash,
      amountUsd: req.amountUsd,
    });
    return { event, intentHash };
  }

  async function run(req: ActRequest, proof: HemoProof | undefined, executor: Executor): Promise<ActResult> {
    const bad = invalid(req);
    if (bad) return { status: "denied", reason: "INVALID_REQUEST", detail: bad };

    if (deps.admission) {
      const a = await deps.admission({ tenantId: req.tenantId, agentId: req.agentId, principalId: req.principalId });
      if (a.ok === false) return { status: "denied", reason: "ADMISSION_REFUSED", detail: a.reason };
    }

    const { event, intentHash } = await buildEvent(req);
    deps.observability.record(event);

    let boundMandate: Mandate | null = null;
    if (req.mandateId || requireMandate) {
      const checked = await mandates.check(req, event.atMs);
      if (checked.ok === false) {
        const outOfFrame = checked.reason === "MANDATE_ACTION_DENIED" || checked.reason === "MANDATE_ACTION_OUT_OF_SCOPE"
          || checked.reason === "MANDATE_BUDGET_EXCEEDED" || checked.reason === "MANDATE_COST_EXCEEDED"
          || checked.reason === "MANDATE_REGION_MISMATCH" || checked.reason === "MANDATE_DATA_CLASS";
        if (outOfFrame) {
          await contain(event, intentHash, { level: "critical", score: 0.9, requiresHuman: true, tier: "hot_biometric", circuit: "open", reasons: [checked.reason], matchedRuleIds: [], driftTripped: false }, [
            { kind: "suspend", reason: checked.reason, source: "mandate" },
            { kind: "escalate_human", reason: "MANDATE_REBIND_REQUIRED", source: "mandate" },
          ]);
        }
        await rec(event, intentHash, "mandate_violation", "denied", null, { reason: checked.reason });
        return { status: "denied", reason: "MANDATE_REFUSED", detail: checked.reason };
      }
      boundMandate = checked.mandate;
    }

    const mandateExtra = boundMandate ? { mandate: { mandateId: boundMandate.mandateId, mandateHash: boundMandate.mandateHash } } : {};

    const st = deps.containment.status(event.tenantId, event.agentId, event.atMs);
    if (st.state !== "active") {
      await rec(event, intentHash, "blocked", "denied", null, { reason: st.reason ?? st.state, ...mandateExtra });
      return { status: "blocked", detail: st.reason ?? st.state, containmentKind: st.kind ?? "block" };
    }

    // La dérive est observée à chaque passe : joindre une preuve ne doit pas
    // permettre d'échapper à la détection (les deux passes d'un flux légitime
    // comptent pour 2 tentatives, le seuil en tient compte).
    const risk = await deps.risk.assess(event, deps.riskContextFor?.(event));
    if (risk.driftTripped) {
      await contain(event, intentHash, risk, [
        { kind: "circuit_open", reason: risk.reasons.join(","), source: "drift" },
        { kind: "escalate_human", reason: "DRIFT_REVIEW_REQUIRED", source: "drift" },
      ]);
    }

    let exec = executor;
    if (event.kind === "physical_command") {
      if (!deps.physical?.enabled || !deps.physical.executor) {
        await rec(event, intentHash, "physical_refused", "denied", risk, { reason: "PHYSICAL_EXECUTION_NOT_VALIDATED" });
        return { status: "denied", reason: "PHYSICAL_EXECUTION_NOT_VALIDATED", detail: "no validated physical executor enabled", risk };
      }
      exec = deps.physical.executor;
    }

    // ── Flux A : non critique ──────────────────────────────────────────────
    if (!risk.requiresHuman) return finish(req, event, intentHash, risk, null, undefined, exec, boundMandate);

    // ── Flux B : critique ──────────────────────────────────────────────────
    if (!proof) {
      await rec(event, intentHash, "human_required", "pending", risk, { reason: risk.reasons.join(",") || "CRITICAL", ...mandateExtra });
      return {
        status: "human_required",
        risk,
        intentHash,
        channels: deps.hemo.channels,
        gateAction: deps.hemo.gateAction,
        sealMaxAgeMs: deps.hemo.sealMaxAgeMs,
        bind: "action",
      };
    }

    const check = deps.hemo.verify(proof, { principalId: event.principalId }, now());
    if (check.ok === false) {
      await rec(event, intentHash, "authorization_denied", "denied", risk, { reason: `HEMO:${check.reason}` });
      return { status: "denied", reason: "HEMO_REFUSED", detail: check.reason, risk };
    }

    const radioFail = checkRadio(event.principalId, event.tenantId, proof.seal.bpm);
    if (radioFail) {
      await rec(event, intentHash, "authorization_denied", "denied", risk, { reason: `RADIO:${radioFail.detail}` });
      return radioFail;
    }

    const authz = await deps.authorization.authorize({
      intentHash,
      principalId: event.principalId,
      gateAction: deps.hemo.gateAction,
      hemo: check.verified,
      seal: proof.seal,
    });
    if (authz.ok === false) {
      const detail = authz.detail ? `${authz.reason}:${authz.detail}` : authz.reason;
      await rec(event, intentHash, "authorization_denied", "denied", risk, { reason: `AUTHZ:${detail}` });
      return { status: "denied", reason: "AUTHORIZATION_REFUSED", detail, risk };
    }

    const s = proof.seal;
    const granted = await rec(event, intentHash, "authorization_granted", "ok", risk, {
      hemo: {
        channel: proof.channel,
        challengeNonceHash: await sha256Hex(s.action_nonce),
        kernelHash: s.kernel_hash,
        auditEventHash: s.audit_event_hash,
        pulseConfidence: s.pulse_confidence,
        ownerScore: proof.ownerMatch.score,
      },
      authz: { tokenHash: authz.token.tokenHash, expiresAtMs: authz.token.expiresAtMs },
      ...mandateExtra,
    });
    if (!granted) {
      return { status: "denied", reason: "LEDGER_UNAVAILABLE", detail: "AUTHORIZATION_NOT_RECORDED", risk };
    }
    if (requireOpposable && !granted.anchored && !deps.ledger.durable) {
      await rec(event, intentHash, "authorization_unanchored", "denied", risk, { reason: "NOT_ANCHORED_NOT_DURABLE" });
      return { status: "denied", reason: "LEDGER_UNAVAILABLE", detail: "AUTHORIZATION_NOT_OPPOSABLE", risk };
    }

    return finish(req, event, intentHash, risk, authz.token, { proof, granted: granted.record }, exec, boundMandate);
  }

  /** Routage (flux D) puis exécution puis ledger. */
  async function finish(
    req: ActRequest,
    event: AgentEvent,
    intentHash: string,
    risk: RiskDecision,
    authz: AuthzToken | null,
    human: { proof: HemoProof; granted: AuditRecord } | undefined,
    exec: Executor,
    boundMandate: Mandate | null,
  ): Promise<ActResult> {
    let routing: RoutingDecision | null = null;
    if (req.routing) {
      routing = deps.routing.select({ risk, needs: req.routing }, deps.candidates);
      if (!routing.selected) {
        await rec(event, intentHash, "denied", "denied", risk, { reason: "NO_COMPLIANT_MODEL" });
        return { status: "denied", reason: "NO_COMPLIANT_MODEL", detail: routing.excluded.map((x) => x.id).join(","), risk };
      }
    }

    let output: unknown;
    try {
      output = await exec({ event, payload: req.payload, risk, routing, authz });
    } catch (e) {
      const detail = e instanceof Error ? e.message : "EXECUTION_ERROR";
      await rec(event, intentHash, "execution_failed", "failed", risk, { reason: detail.slice(0, 200) });
      return { status: "failed", risk, detail, authorized: authz !== null };
    }

    if (boundMandate) {
      await mandates.recordUsage(event.tenantId, boundMandate.mandateId, req.amountUsd ?? 0, req.costUsd ?? 0);
    }

    const done = await rec(event, intentHash, "executed", "ok", risk, {
      ...(authz ? { authz: { tokenHash: authz.tokenHash, expiresAtMs: authz.expiresAtMs } } : {}),
      ...(routing?.selected ? { routing: { modelId: routing.selected.id, reason: routing.reason } } : {}),
      ...(boundMandate ? { mandate: { mandateId: boundMandate.mandateId, mandateHash: boundMandate.mandateHash } } : {}),
    });

    // Un humain a supervisé l'action : le circuit peut se refermer.
    if (authz && risk.circuit !== "closed") deps.risk.resetCircuit(event.agentId);

    return { status: "executed", risk, routing, authorized: authz !== null, output, auditSeq: done?.record.seq ?? null };
  }

  return {
    /**
     * Point d'entrée unique. Sans `proof`, une action critique retourne
     * `human_required` (aucun effet). Avec `proof` (HEMO), le flux B complet.
     */
    act: (req: ActRequest, proof?: HemoProof) => run(req, proof, deps.executor),

    /** Flux C : événement observé (span OTel, trace d'agent). N'autorise rien. */
    async ingest(raw: AgentEvent): Promise<IngestResult | { rejected: string }> {
      const bad = invalid(raw);
      if (bad) return { rejected: bad };
      if (deps.admission) {
        const a = await deps.admission({ tenantId: raw.tenantId, agentId: raw.agentId, principalId: raw.principalId });
        if (a.ok === false) return { rejected: a.reason };
      }
      const event: AgentEvent = { ...raw, atMs: now() };
      deps.observability.record(event);
      const intentHash = await intentHashOf({
        tenantId: event.tenantId,
        agentId: event.agentId,
        principalId: event.principalId,
        action: event.action,
        payloadHash: event.payloadHash,
        amountUsd: event.amountUsd,
      });
      const risk = await deps.risk.assess(event, deps.riskContextFor?.(event));
      const alerts: string[] = [];
      if (risk.level === "critical" && event.kind !== "intent") alerts.push("CRITICAL_OBSERVED");
      if (risk.driftTripped) {
        alerts.push(...risk.reasons.filter((r) => r.startsWith("DRIFT_")));
        await contain(event, intentHash, risk, [
          { kind: "circuit_open", reason: risk.reasons.join(","), source: "drift" },
          { kind: "escalate_human", reason: "DRIFT_REVIEW_REQUIRED", source: "drift" },
        ]);
      }
      return { risk, alerts };
    },

    /** Restreindre : jamais de preuve requise. */
    async restrict(input: { tenantId: string; agentId: string; kind: "block" | "suspend"; reason: string; untilMs?: number }) {
      const action: ContainmentAction = { ...input, atMs: now(), source: "operator" };
      deps.containment.apply(action);
      await rec(
        { tenantId: input.tenantId, agentId: input.agentId, principalId: "operator", action: `pathos.containment.${input.kind}` },
        await sha256Hex(`restrict|${input.tenantId}|${input.agentId}|${action.atMs}`),
        "containment",
        "ok",
        null,
        { reason: input.reason, containment: { kind: input.kind } },
      );
    },

    /**
     * Émet un mandat multi-actions. Sans preuve : human_required (bind=mandate).
     * Avec HEMO : cadre signé, révocable, jamais un `*` silencieux.
     */
    async issueMandate(
      input: { tenantId: string; agentId: string; principalId: string; frame: MandateFrame; prevMandateId?: string | null },
      proof?: HemoProof,
    ): Promise<ActResult | { status: "issued"; mandate: Mandate }> {
      const req: ActRequest = {
        tenantId: input.tenantId,
        agentId: input.agentId,
        principalId: input.principalId,
        action: input.prevMandateId ? "pathos.mandate.rebind" : "pathos.mandate.issue",
        payload: { purposeHash: input.frame.purposeHash, expiresAtMs: input.frame.expiresAtMs },
      };
      const { event, intentHash } = await buildEvent(req);
      if (!proof) {
        await rec(event, intentHash, "human_required", "pending", null, { reason: "MANDATE_HEMO_REQUIRED" });
        return {
          status: "human_required",
          risk: { level: "critical", score: 0.9, requiresHuman: true, tier: "hot_biometric", circuit: "closed", reasons: ["MANDATE_HEMO_REQUIRED"], matchedRuleIds: [], driftTripped: false },
          intentHash,
          channels: deps.hemo.channels,
          gateAction: deps.hemo.gateAction,
          sealMaxAgeMs: deps.hemo.sealMaxAgeMs,
          bind: "mandate",
        };
      }
      const check = deps.hemo.verify(proof, { principalId: input.principalId }, now());
      if (check.ok === false) {
        await rec(event, intentHash, "authorization_denied", "denied", null, { reason: `HEMO:${check.reason}` });
        return { status: "denied", reason: "HEMO_REFUSED", detail: check.reason };
      }
      const radioFail = checkRadio(input.principalId, input.tenantId, proof.seal.bpm);
      if (radioFail) {
        await rec(event, intentHash, "authorization_denied", "denied", null, { reason: `RADIO:${radioFail.detail}` });
        return radioFail;
      }
      const issued = await mandates.issue({
        tenantId: input.tenantId,
        agentId: input.agentId,
        principalId: input.principalId,
        frame: input.frame,
        prevMandateId: input.prevMandateId,
        hemo: {
          channel: proof.channel,
          challengeNonceHash: await sha256Hex(proof.seal.action_nonce),
          ownerScore: proof.ownerMatch.score,
        },
      }, now());
      if (issued.ok === false) {
        await rec(event, intentHash, "mandate_violation", "denied", null, { reason: issued.reason });
        return { status: "denied", reason: "MANDATE_REFUSED", detail: issued.reason };
      }
      if (input.prevMandateId) await mandates.revoke(input.tenantId, input.prevMandateId, now());
      const kind = input.prevMandateId ? "mandate_rebind" : "mandate_issued";
      await rec(event, intentHash, kind, "ok", null, {
        hemo: {
          channel: proof.channel,
          challengeNonceHash: await sha256Hex(proof.seal.action_nonce),
          kernelHash: proof.seal.kernel_hash,
          auditEventHash: proof.seal.audit_event_hash,
          pulseConfidence: proof.seal.pulse_confidence,
          ownerScore: proof.ownerMatch.score,
        },
        mandate: { mandateId: issued.mandate.mandateId, mandateHash: issued.mandate.mandateHash },
      });
      if (input.prevMandateId) {
        deps.containment.release(input.tenantId, input.agentId, now());
        deps.risk.resetCircuit(input.agentId);
      }
      return { status: "issued", mandate: issued.mandate };
    },

    async revokeMandate(input: { tenantId: string; mandateId: string; reason: string }) {
      const m = await mandates.revoke(input.tenantId, input.mandateId, now());
      if (m) {
        await rec(
          { tenantId: input.tenantId, agentId: m.agentId, principalId: m.principalId, action: "pathos.mandate.revoke" },
          await sha256Hex(`revoke|${input.tenantId}|${input.mandateId}`),
          "mandate_revoked",
          "ok",
          null,
          { reason: input.reason, mandate: { mandateId: m.mandateId, mandateHash: m.mandateHash } },
        );
      }
      return m;
    },

    getMandate: (tenantId: string, mandateId: string) => mandates.get(tenantId, mandateId),

    /** Lever un confinement = action critique : même flux B, preuve HEMO obligatoire. */
    releaseAgent(input: { tenantId: string; principalId: string; targetAgentId: string }, proof?: HemoProof) {
      const req: ActRequest = {
        tenantId: input.tenantId,
        principalId: input.principalId,
        agentId: `operator:${input.principalId}`.slice(0, 128),
        action: "pathos.containment.release",
        payload: { targetAgentId: input.targetAgentId },
      };
      return run(req, proof, async () => {
        const released = deps.containment.release(input.tenantId, input.targetAgentId, now());
        deps.risk.resetCircuit(input.targetAgentId);
        return { released: released !== null, targetAgentId: input.targetAgentId };
      });
    },
  };
}

export type ControlPlane = ReturnType<typeof createControlPlane>;
