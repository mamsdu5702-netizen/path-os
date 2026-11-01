/**
 * @artek/path-os — TypeScript client.
 *
 * Bring your own LivingGatePort (server-drawn nonces). This package does not
 * ship Pulse-Derived Key, camera extraction, or a clinical app.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { createAuthorizationService, type LivingGatePort } from "../authorization";
import { InMemoryLedgerStore, createLedger, type LedgerAnchor, type LedgerStore } from "../audit-ledger";
import { createContainment } from "../containment";
import { createControlPlane } from "../control-plane";
import type {
  ActRequest,
  ActResult,
  AgentEvent,
  Executor,
  HemoProof,
  MandateFrame,
  ModelCandidate,
  PolicyPack,
} from "../core";
import { createHemoCore } from "../hemo-core";
import { buildEvidenceBundle, createAdmission, createPacksFor, resolveTenant, type TenantRegistry } from "../mocorp";
import { createObservability, normalizeOtelSpan, type OtelSpan } from "../observability";
import { createRiskEngine, type RemoteGatewayPort } from "../risk-engine";
import type { RadioLeaseService } from "../radio-lease";
import { createRoutingEngine } from "../routing-engine";

const noGate: LivingGatePort = {
  async issueLive() {
    return { ok: false, error: "NO_LIVING_GATE_PORT" };
  },
  async verify() {
    return { ok: false, error: "NO_LIVING_GATE_PORT" };
  },
};

export interface PathOsConfig {
  executor: Executor;
  tenant: { tenantId: string; policyPacks?: PolicyPack[] } | { apiKey: string; registry: TenantRegistry };
  candidates?: ModelCandidate[];
  ledgerStore?: LedgerStore;
  /** Durable server seal. Omit / null = in-memory ledger only (not opposable). */
  anchor?: LedgerAnchor | null;
  /** Required for any critical act. Server-drawn nonces. */
  gate?: LivingGatePort;
  remoteGateway?: RemoteGatewayPort;
  physical?: { enabled: boolean; executor?: Executor };
  requireOpposableAudit?: boolean;
  /** Horloge serveur injectable (tests, démonstrations déterministes). Défaut : `Date.now`. */
  now?: () => number;
  radio?: RadioLeaseService;
  requireRadio?: boolean;
}

export type PathOsActInput = Omit<ActRequest, "tenantId">;

export function createPathOs(config: PathOsConfig) {
  const multi = "apiKey" in config.tenant ? config.tenant : null;
  const single = "tenantId" in config.tenant ? config.tenant : null;

  const tenantIdPromise: Promise<string | null> = multi
    ? resolveTenant(multi.registry, multi.apiKey).then((t) => t?.id ?? null)
    : Promise.resolve(single!.tenantId);

  const containment = createContainment();
  const observability = createObservability();
  const ledger = createLedger({
    store: config.ledgerStore ?? new InMemoryLedgerStore(),
    anchor: config.anchor ?? undefined,
  });

  const cp = createControlPlane({
    observability,
    risk: createRiskEngine({
      remoteGateway: config.remoteGateway,
      packsFor: multi ? createPacksFor({ registry: multi.registry }) : () => single?.policyPacks ?? [],
    }),
    routing: createRoutingEngine(),
    candidates: config.candidates ?? [],
    hemo: createHemoCore(),
    authorization: createAuthorizationService(config.gate ?? noGate),
    ledger,
    containment,
    executor: config.executor,
    admission: multi ? createAdmission({ registry: multi.registry }) : undefined,
    physical: config.physical,
    requireOpposableAudit: config.requireOpposableAudit,
    now: config.now,
    radio: config.radio,
    requireRadio: config.requireRadio,
  });

  const denied = (): ActResult => ({ status: "denied", reason: "ADMISSION_REFUSED", detail: "INVALID_API_KEY" });

  return {
    async act(input: PathOsActInput, proof?: HemoProof): Promise<ActResult> {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.act({ ...input, tenantId }, proof) : denied();
    },

    /** Span OTel (OTLP/JSON) → événement observé. N'autorise rien. */
    async ingestSpan(span: OtelSpan, defaults: { principalId?: string } = {}) {
      const tenantId = await tenantIdPromise;
      if (!tenantId) return { rejected: "INVALID_API_KEY" };
      const event = await normalizeOtelSpan(span, { tenantId, principalId: defaults.principalId });
      // Le tenant de la clé API écrase tout tenant déclaré dans le span.
      return event ? cp.ingest({ ...event, tenantId }) : { rejected: "UNATTRIBUTABLE_SPAN" };
    },

    async ingest(event: Omit<AgentEvent, "tenantId">) {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.ingest({ ...event, tenantId }) : { rejected: "INVALID_API_KEY" };
    },

    async issueMandate(
      input: { agentId: string; principalId: string; frame: MandateFrame; prevMandateId?: string | null },
      proof?: HemoProof,
    ) {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.issueMandate({ ...input, tenantId }, proof) : denied();
    },

    async revokeMandate(input: { mandateId: string; reason: string }) {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.revokeMandate({ ...input, tenantId }) : null;
    },

    async getMandate(mandateId: string) {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.getMandate(tenantId, mandateId) : null;
    },

    async restrict(input: { agentId: string; kind: "block" | "suspend"; reason: string; untilMs?: number }) {
      const tenantId = await tenantIdPromise;
      if (tenantId) await cp.restrict({ ...input, tenantId });
    },

    /** Lever un confinement exige une preuve HEMO. */
    async releaseAgent(input: { principalId: string; targetAgentId: string }, proof?: HemoProof): Promise<ActResult> {
      const tenantId = await tenantIdPromise;
      return tenantId ? cp.releaseAgent({ ...input, tenantId }, proof) : denied();
    },

    async verifyLedger() {
      const tenantId = await tenantIdPromise;
      return tenantId ? ledger.verify(tenantId) : null;
    },

    async evidence(range?: { fromSeq?: number; toSeq?: number }) {
      const tenantId = await tenantIdPromise;
      return tenantId ? buildEvidenceBundle(ledger, tenantId, range) : null;
    },

    /** Ouvre le bail radio à la connexion humaine. `simulated` interdit en production. */
    async openRadio(principalId: string, opts?: { simulated?: boolean }) {
      const tenantId = await tenantIdPromise;
      if (!tenantId || !config.radio) return null;
      return config.radio.open({ tenantId, principalId, simulated: opts?.simulated }, Date.now());
    },

    /** Ferme le bail à la déconnexion : plus aucun acte critique. */
    async closeRadio(principalId: string) {
      const tenantId = await tenantIdPromise;
      if (!tenantId || !config.radio) return null;
      return config.radio.close(tenantId, principalId, Date.now());
    },

    containment,
    observability,
  };
}

export type PathOs = ReturnType<typeof createPathOs>;
export type { ActResult, HemoProof } from "../core";
export { hemoProofFromCapture, PATH_OS_GATE_ACTION } from "../hemo-core";
