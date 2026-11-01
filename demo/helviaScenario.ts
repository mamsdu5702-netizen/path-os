/**
 * Scénario « Helvia Logistique » (entreprise FICTIVE).
 *
 * Moteur = vrai control plane. En live (page /path-os) : caméra, Living Gate
 * serveur, ancre d'audit. Sans `live` : tests unitaires, passerelle simulée.
 * L'exécuteur n'envoie jamais d'argent ni d'ordre robotique.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { createPathOs, type PathOs } from "../sdk";
import { globalShadowSwarm } from "../ports/shadow";
import { InMemoryLedgerStore, type LedgerAnchor } from "../audit-ledger";
import type { LivingGatePort } from "../authorization";
import { sha256Hex } from "../core/hash";
import type { ActResult, HemoProof, Mandate, MandateFrame, ModelCandidate } from "../core/types";
import { AI_ACT_HUMAN_OVERSIGHT, PAYMENTS } from "../mocorp/policyPacks";
import { createRadioLeaseService, RADIO_LEASE_DEMO_MAX_AGE_MS, type RadioLeaseService } from "../radio-lease";
import { SimulatedLivingGate, simulatedProof } from "./simulatedGate";

export type HelviaProve = (ctx: { principalId: string; stepId: string }) => Promise<HemoProof>;

export type HelviaLive = {
  gate: LivingGatePort;
  prove: HelviaProve;
  anchor?: LedgerAnchor | null;
};

export const TENANT_ID = "helvia-logistique";
export const SARAH = "sarah.cfo";

export const CANDIDATES: ModelCandidate[] = [
  { id: "eu-small", provider: "Fournisseur A (UE)", costPer1kTokensUsd: 0.1, p50LatencyMs: 300, quality: 0.7, processingRegions: ["eu"], maxRiskLevel: "elevated", complianceTags: ["aiact.gpai"] },
  { id: "eu-large", provider: "Fournisseur B (UE)", costPer1kTokensUsd: 0.6, p50LatencyMs: 900, quality: 0.95, processingRegions: ["eu"], maxRiskLevel: "critical", complianceTags: ["aiact.gpai"] },
  { id: "us-cheap", provider: "Fournisseur C (US)", costPer1kTokensUsd: 0.02, p50LatencyMs: 200, quality: 0.6, processingRegions: ["us"], maxRiskLevel: "critical", complianceTags: [] },
];

export type Verdict = "ok" | "refused" | "pending" | "alert";

/** Décision du control plane, dérivée de la réponse réelle du moteur. */
export type Decision = "allow" | "step_up" | "deny" | "contain";

export interface StepOutcome {
  verdict: Verdict;
  decision: Decision;
  /** Ce que PATH-OS a répondu, en une ligne. */
  headline: string;
  /** Détails lisibles (raisons, modèle choisi, etc.). */
  details: string[];
  /** Codes techniques renvoyés par le moteur (pour le détail repliable). */
  codes: string[];
}

export interface ScenarioStep {
  id: string;
  time: string;
  title: string;
  /** Mise en situation, avant la décision. */
  story: string;
  /** Explication du résultat, en langage clair (la décision, elle, vient du moteur). */
  plain: string;
  agent: string;
  action: string;
  /** Si true, l'étape attend une preuve pulsatile réelle (live). */
  needsHuman?: boolean;
  run(): Promise<StepOutcome>;
}

export interface AgentInfo {
  id: string;
  role: string;
}

export const AGENTS: AgentInfo[] = [
  { id: "agent-support", role: "Support client" },
  { id: "agent-redaction", role: "Rédaction (LLM)" },
  { id: "agent-compta", role: "Comptabilité" },
  { id: "agent-scraper", role: "Collecte de données" },
  { id: "cobot-quai-3", role: "Cobot · quai 3" },
];

export type AgentState = "active" | "circuit_open" | "suspended" | "blocked" | "frozen";

export interface DemoWorld {
  pathOs: PathOs;
  steps: ScenarioStep[];
  /** Effets « réels » simulés : ce que les agents ont VRAIMENT pu faire. */
  effects: string[];
  radio: RadioLeaseService;
  /** État réel de l'agent : confinement + circuit du Shadow Gate. */
  agentState(agentId: string): AgentState;
}

const levelFr = { low: "bas", elevated: "élevé", critical: "critique" } as const;

function describe(r: ActResult): StepOutcome {
  switch (r.status) {
    case "executed":
      return {
        verdict: "ok",
        decision: "allow",
        headline: r.authorized ? "Exécuté — après preuve humaine" : "Exécuté — sans humain (risque bas)",
        codes: [],
        details: [
          `Risque : ${levelFr[r.risk.level]}`,
          ...(r.routing?.selected ? [`Modèle choisi : ${r.routing.selected.id} — ${r.routing.reason}`] : []),
          ...(r.routing?.excluded.length ? [`Exclus : ${r.routing.excluded.map((e) => `${e.id} (${e.reasons.join(", ")})`).join(" ; ")}`] : []),
        ],
      };
    case "human_required":
      return {
        verdict: "pending",
        decision: "step_up",
        headline: "Humain requis — rien n'est exécuté",
        codes: r.risk.reasons,
        details: [`Risque : ${levelFr[r.risk.level]}`, ...r.risk.reasons, `Preuve attendue : canal ${r.channels.computer} (ordinateur) ou ${r.channels.phone} (téléphone)`],
      };
    case "denied":
      return { verdict: "refused", decision: "deny", headline: `Refusé — ${r.reason}`, codes: [r.reason, r.detail], details: [r.detail] };
    case "blocked":
      return { verdict: "refused", decision: "contain", headline: "Bloqué — agent confiné", codes: [r.containmentKind, r.detail], details: [r.detail] };
    case "failed":
      return { verdict: "alert", decision: "deny", headline: "Échec d'exécution", codes: [r.detail], details: [r.detail] };
  }
}

export async function createHelviaWorld(live?: HelviaLive): Promise<DemoWorld> {
  // Le Shadow Gate est un singleton de page : « Recommencer » repart d'un circuit fermé.
  for (const a of AGENTS) globalShadowSwarm.sidecarFor(a.id).resetCircuit();
  const simGate = live ? null : new SimulatedLivingGate();
  const gate = live?.gate ?? simGate!;
  const effects: string[] = [];
  const store = new InMemoryLedgerStore();

  // Horloge « serveur » : réelle, sauf pendant la rafale où elle avance de 20 ms par appel.
  // La rafale (61 événements en < 10 s) ne dépend ainsi ni de la vitesse de l'appareil ni de sa charge.
  let virtualNowMs: number | null = null;

  const radio = live
    ? createRadioLeaseService({ forbidSimulated: true })
    : createRadioLeaseService({ maxAgeMs: RADIO_LEASE_DEMO_MAX_AGE_MS });
  if (!live) radio.open({ tenantId: TENANT_ID, principalId: SARAH, simulated: true }, Date.now());

  const pathOs = createPathOs({
    now: () => virtualNowMs ?? Date.now(),
    tenant: { tenantId: TENANT_ID, policyPacks: [PAYMENTS, AI_ACT_HUMAN_OVERSIGHT] },
    candidates: CANDIDATES,
    ledgerStore: store,
    gate,
    anchor: live ? (live.anchor === undefined ? undefined : live.anchor) : null,
    requireOpposableAudit: Boolean(live),
    radio,
    requireRadio: !live,
    executor: async ({ event, authz }) => {
      effects.push(`${event.agentId} → ${event.action}${authz ? " (autorisé HEMO)" : ""}`);
      return { simulated: true };
    },
  });

  const transfer = {
    agentId: "agent-compta",
    principalId: SARAH,
    action: "payments.transfer.create",
    amountUsd: 12_000,
    payload: { to: "FR76…FOURNISSEUR-ACME", amount: 12_000, currency: "EUR", invoice: "INV-2026-0451" },
  };

  let pendingProof: HemoProof | null = null;
  let liveMandate: Mandate | null = null;

  async function humanProof(stepId: string): Promise<HemoProof> {
    if (live) {
      const proof = await live.prove({ principalId: SARAH, stepId });
      pendingProof = proof;
      return proof;
    }
    return simulatedProof(simGate!, { principalId: SARAH });
  }

  async function exportFrame(hours = 6): Promise<MandateFrame> {
    return {
      allowActions: ["crm.contact.read", "llm.chat.complete"],
      denyActions: ["payments.*", "physical.*"],
      maxAmountUsd: 0,
      dataRegion: "eu",
      purposeHash: await sha256Hex("prepare EU customer brief, no payments, no robot"),
      expiresAtMs: Date.now() + hours * 3_600_000,
    };
  }

  function describeIssued(r: ActResult | { status: "issued"; mandate: Mandate }): StepOutcome {
    if (r.status === "issued") {
      return {
        verdict: "ok",
        decision: "allow",
        headline: r.mandate.prevMandateId ? "Mandat prolongé — après preuve humaine" : "Mandat scellé — après preuve humaine",
        codes: [r.mandate.mandateId],
        details: [
          `Cadre : ${r.mandate.frame.allowActions.join(", ")}`,
          `Interdit : ${r.mandate.frame.denyActions.join(", ")}`,
          `Région : ${r.mandate.frame.dataRegion ?? "—"}`,
        ],
      };
    }
    return describe(r);
  }

  const steps: ScenarioStep[] = [
    {
      id: "read",
      time: "09:00",
      title: "Lecture d'une fiche client",
      story: "L'agent support consulte un contact dans le CRM. Action banale, lecture seule.",
      plain: "Risque bas : exécuté tout de suite, sans déranger personne. Chaque action reste tracée.",
      agent: "agent-support",
      action: "crm.contact.read",
      async run() {
        return describe(await pathOs.act({ agentId: "agent-support", principalId: "equipe.support", kind: "tool_call", action: "crm.contact.read", payload: { contactId: "C-1042" } }));
      },
    },
    {
      id: "routing",
      time: "09:02",
      title: "Choix d'un modèle (données en UE)",
      story: "Un agent veut appeler un modèle de langage. Les données doivent rester en Union européenne.",
      plain: "Le routeur écarte le modèle américain (hors UE) et retient le meilleur modèle conforme.",
      agent: "agent-redaction",
      action: "llm.chat.complete",
      async run() {
        return describe(
          await pathOs.act({
            agentId: "agent-redaction",
            principalId: "equipe.support",
            kind: "model_call",
            action: "llm.chat.complete",
            payload: { prompt: "(masqué)" },
            routing: { requiredResidency: ["eu"], minQuality: 0.6, complianceTags: ["aiact.gpai"] },
          }),
        );
      },
    },
    {
      id: "critical",
      time: "09:10",
      title: "Virement de 12 000 € demandé",
      story: "L'agent comptabilité demande un virement : montant élevé, domaine paiement.",
      plain: "Action critique : rien n'est exécuté. PATH-OS exige la preuve d'un humain vivant.",
      agent: "agent-compta",
      action: "payments.transfer.create",
      async run() {
        return describe(await pathOs.act(transfer));
      },
    },
    {
      id: "authorize",
      time: "09:11",
      title: "Sarah valide avec son pouls",
      story: "Sarah, directrice financière, valide depuis son ordinateur. Caméra réelle, nonce serveur, jeton one-shot.",
      plain: "Canal cohérent, propriétaire reconnu, preuve fraîche : un jeton à usage unique, lié à CE virement, est émis.",
      agent: "agent-compta",
      action: "payments.transfer.create",
      needsHuman: true,
      async run() {
        pendingProof = await humanProof("authorize");
        return describe(await pathOs.act(transfer, pendingProof));
      },
    },
    {
      id: "replay",
      time: "09:12",
      title: "Rejeu de la preuve par un agent compromis",
      story: "L'agent compromis récupère la preuve de Sarah et la rejoue pour un second virement.",
      plain: "Le défi de cette preuve a déjà servi : un second usage est refusé, rien n'est exécuté.",
      agent: "agent-compta",
      action: "payments.transfer.create",
      async run() {
        // La démo isole UNE propriété : le défi déjà consommé. On rafraîchit donc
        // l'horodatage du scellé pour ne pas confondre avec une simple expiration
        // (en production, un scellé retouché échouerait en plus à l'intégrité serveur).
        const base = pendingProof ?? (await humanProof("replay"));
        const replayed = { ...base, seal: { ...base.seal, action_seal_ms: Date.now() } };
        return describe(await pathOs.act({ ...transfer, payload: { ...transfer.payload, invoice: "INV-2026-0452" } }, replayed));
      },
    },
    {
      id: "wrong-person",
      time: "09:15",
      title: "Un collègue tente avec son propre pouls",
      story: "Un collègue se présente à la place de Sarah.",
      plain: "Le pouls est bien vivant, mais ce n'est pas celui du propriétaire enrôlé : refusé.",
      agent: "agent-compta",
      action: "payments.transfer.create",
      async run() {
        return describe(
          await pathOs.act(
            { ...transfer, payload: { ...transfer.payload, invoice: "INV-2026-0453" } },
            pendingProof
              ? { ...pendingProof, ownerMatch: { verdict: "reject" as const, score: 0.2 } }
              : live
                ? { ...(await humanProof("wrong-person")), ownerMatch: { verdict: "reject" as const, score: 0.2 } }
                : simulatedProof(simGate!, { principalId: SARAH, ownerVerdict: "reject" }),
          ),
        );
      },
    },
    {
      id: "wrong-channel",
      time: "09:17",
      title: "Preuve du mauvais canal",
      story: "Une preuve capturée par la caméra arrière est présentée depuis un ordinateur.",
      plain: "Un type d'appareil, un seul canal de mesure : on ne compare jamais deux canaux différents.",
      agent: "agent-compta",
      action: "payments.transfer.create",
      async run() {
        return describe(
          await pathOs.act(
            { ...transfer, payload: { ...transfer.payload, invoice: "INV-2026-0454" } },
            pendingProof
              ? { ...pendingProof, channel: "apex_rear" as const, enrolledChannel: "apex_rear" as const }
              : live
                ? { ...(await humanProof("wrong-channel")), channel: "apex_rear" as const, enrolledChannel: "apex_rear" as const }
                : simulatedProof(simGate!, { principalId: SARAH, deviceClass: "computer", channel: "apex_rear", enrolledChannel: "apex_rear" }),
          ),
        );
      },
    },
    {
      id: "burst",
      time: "09:20",
      title: "Un agent s'emballe : 61 lectures en quelques secondes",
      story: "Chaque lecture est banale, mais le rythme ne l'est pas.",
      plain: "Le circuit de l'agent s'ouvre et un humain est alerté : tout ce qu'il demande devient critique.",
      agent: "agent-scraper",
      action: "crm.contact.read ×61",
      async run() {
        let last: ActResult | null = null;
        let next: ActResult;
        const t0 = Date.now();
        try {
          for (let i = 0; i < 61; i++) {
            virtualNowMs = t0 + i * 20;
            last = await pathOs.act({ agentId: "agent-scraper", principalId: "equipe.support", kind: "tool_call", action: "crm.contact.read", payload: { contactId: `C-${i}` } });
          }
          virtualNowMs = t0 + 62 * 20;
          next = await pathOs.act({ agentId: "agent-scraper", principalId: "equipe.support", kind: "tool_call", action: "crm.contact.read", payload: { contactId: "C-next" } });
        } finally {
          virtualNowMs = null;
        }
        const alerts = pathOs.containment.alerts(TENANT_ID).length;
        const o = describe(next);
        const contained = next.status === "blocked" || (next.status === "human_required" && next.risk.circuit !== "closed");
        return {
          verdict: next.status === "human_required" || next.status === "blocked" ? "alert" : "ok",
          decision: contained ? "contain" : o.decision,
          headline: `Après la rafale : ${o.headline}`,
          codes: o.codes,
          details: [...o.details, `Alertes humaines en attente : ${alerts}`, ...(last && last.status === "human_required" ? last.risk.reasons : [])],
        };
      },
    },
    {
      id: "suspend",
      time: "09:22",
      title: "Sarah suspend l'agent",
      story: "Restreindre ne demande aucune preuve : on peut toujours freiner.",
      plain: "L'agent est suspendu : plus aucune de ses demandes n'est exécutée.",
      agent: "agent-scraper",
      action: "pathos.containment.suspend",
      async run() {
        await pathOs.restrict({ agentId: "agent-scraper", kind: "suspend", reason: "RAFALE_DETECTEE" });
        return describe(await pathOs.act({ agentId: "agent-scraper", principalId: "equipe.support", kind: "tool_call", action: "crm.contact.read", payload: { contactId: "C-1" } }));
      },
    },
    {
      id: "release",
      time: "09:25",
      title: "Réactivation de l'agent",
      story: "Lever un blocage est critique : freiner est libre, relancer exige un humain.",
      plain: "Sans preuve, rien ne bouge. Avec le pouls de Sarah, l'agent redevient actif.",
      agent: "agent-scraper",
      action: "pathos.containment.release",
      needsHuman: true,
      async run() {
        const first = await pathOs.releaseAgent({ principalId: SARAH, targetAgentId: "agent-scraper" });
        const done = await pathOs.releaseAgent({ principalId: SARAH, targetAgentId: "agent-scraper" }, await humanProof("release"));
        const o = describe(done);
        const fr = (s: ActResult["status"]) => (s === "human_required" ? "preuve exigée" : s === "executed" ? "agent réactivé" : "refusé");
        return { ...o, headline: `Sans preuve : ${fr(first.status)} · Avec le pouls de Sarah : ${fr(done.status)}` };
      },
    },
    {
      id: "mandate-issue",
      time: "10:00",
      title: "Sarah scelle un mandat de 6 heures",
      story: "Elle autorise l'agent rédaction à lire le CRM et à rédiger en UE. Aucun paiement, aucun robot.",
      plain: "Le mandat n'est pas un MFA du matin : c'est un cadre signé. Toute action hors cadre sera suspendue.",
      agent: "agent-redaction",
      action: "pathos.mandate.issue",
      needsHuman: true,
      async run() {
        const first = await pathOs.issueMandate({ agentId: "agent-redaction", principalId: SARAH, frame: await exportFrame() });
        const done = await pathOs.issueMandate({ agentId: "agent-redaction", principalId: SARAH, frame: await exportFrame() }, await humanProof("mandate-issue"));
        if (done.status === "issued") liveMandate = done.mandate;
        const o = describeIssued(done);
        const pending = first.status === "human_required" ? "preuve exigée" : first.status;
        return { ...o, headline: `Sans preuve : ${pending} · ${o.headline}` };
      },
    },
    {
      id: "mandate-ok",
      time: "10:05",
      title: "L'agent rédige dans le cadre du mandat",
      story: "Quatre heures de rédaction en UE, toujours le même mandat de 10h00.",
      plain: "Dans le cadre : exécuté. Le journal lie l'action au mandat, pas seulement à un log.",
      agent: "agent-redaction",
      action: "llm.chat.complete",
      async run() {
        return describe(
          await pathOs.act({
            agentId: "agent-redaction",
            principalId: SARAH,
            kind: "model_call",
            action: "llm.chat.complete",
            dataRegion: "eu",
            mandateId: liveMandate?.mandateId,
            payload: { prompt: "(masqué)" },
            routing: { requiredResidency: ["eu"], minQuality: 0.6, complianceTags: ["aiact.gpai"] },
          }),
        );
      },
    },
    {
      id: "mandate-out",
      time: "14:00",
      title: "L'agent tente un virement hors mandat",
      story: "L'agent, toujours « autorisé » depuis 10h, demande un virement. Le mandat l'interdit.",
      plain: "Sortie de mandat : rien n'est exécuté, l'agent est suspendu, une re-autorisation humaine est exigée.",
      agent: "agent-redaction",
      action: "payments.transfer.create",
      async run() {
        return describe(
          await pathOs.act({
            agentId: "agent-redaction",
            principalId: SARAH,
            action: "payments.transfer.create",
            amountUsd: 12_000,
            dataRegion: "eu",
            mandateId: liveMandate?.mandateId,
            payload: { to: "FR76…HORS-MANDAT", amount: 12_000 },
          }),
        );
      },
    },
    {
      id: "mandate-rebind",
      time: "14:02",
      title: "Sarah prolonge le mandat avec son pouls",
      story: "Elle ne « débloque » pas l'agent : elle signe un nouveau cadre, lié au précédent.",
      plain: "Nouveau sceau HEMO, ancien mandat révoqué, agent réactivé. La chaîne Humain → Mandat → Actions reste intacte.",
      agent: "agent-redaction",
      action: "pathos.mandate.rebind",
      needsHuman: true,
      async run() {
        const done = await pathOs.issueMandate(
          { agentId: "agent-redaction", principalId: SARAH, frame: await exportFrame(), prevMandateId: liveMandate?.mandateId },
          await humanProof("mandate-rebind"),
        );
        if (done.status === "issued") liveMandate = done.mandate;
        return describeIssued(done);
      },
    },
    {
      id: "physical",
      time: "16:00",
      title: "Un cobot reçoit « bouger le bras »",
      story: "Un robot reçoit l'ordre de déplacer son bras, preuve de Sarah comprise.",
      plain: "Refusé par politique : aucune exécution physique n'est validée, même avec une preuve parfaite.",
      agent: "cobot-quai-3",
      action: "physical.move_arm",
      async run() {
        const proof = pendingProof ?? (await humanProof("physical"));
        return describe(
          await pathOs.act(
            { agentId: "cobot-quai-3", principalId: SARAH, kind: "physical_command", action: "physical.move_arm", payload: { zoneId: "quai-3", speed: 0.2 } },
            proof,
          ),
        );
      },
    },
    {
      id: "disconnect",
      time: "18:00",
      title: live ? "Canal radio : matériel absent" : "Sarah quitte le champ Wi‑Fi",
      story: live
        ? "Aucun capteur CSI n'est branché. Le canal radio est déclaré indisponible, jamais simulé."
        : "Fin de journée : le corps sort du volume radio. Le bail CSI se ferme.",
      plain: live
        ? "Sans matériel radio, PATH-OS ne prétend pas une présence Wi‑Fi. L'identité reste optique."
        : "Présence coupée : même avec un pouls encore frais, plus aucun acte critique. Le champ ne remplace pas l'identité, mais sans lui rien ne passe.",
      agent: "sarah.cfo",
      action: "pathos.radio.close",
      async run() {
        if (live) {
          radio.open({ tenantId: TENANT_ID, principalId: SARAH, simulated: false }, Date.now());
          const chk = radio.check({ tenantId: TENANT_ID, principalId: SARAH }, Date.now());
          const reason = chk.ok ? "RADIO_OK" : chk.reason;
          return {
            verdict: "refused",
            decision: "deny",
            headline: "Canal radio indisponible — matériel CSI non branché",
            codes: [reason],
            details: ["Le champ radio n'est pas simulé. Sans capteur CSI, le canal est déclaré indisponible."],
          };
        }
        radio.close(TENANT_ID, SARAH, Date.now());
        const r = await pathOs.act(
          {
            agentId: "agent-compta",
            principalId: SARAH,
            action: "payments.transfer.create",
            amountUsd: 12_000,
            payload: { to: "FR76…APRES-COUPURE", amount: 12_000 },
          },
          simulatedProof(simGate!, { principalId: SARAH }),
        );
        const o = describe(r);
        const closed = r.status === "denied" && r.detail === "RADIO_LEASE_CLOSED";
        return { ...o, headline: closed ? "Bail radio fermé — plus aucun acte critique" : o.headline };
      },
    },
  ];

  const agentState = (agentId: string): AgentState => {
    const c = pathOs.containment.status(TENANT_ID, agentId);
    if (c.state === "blocked") return "blocked";
    if (c.state === "suspended") return "suspended";
    if (c.state === "frozen_physical") return "frozen";
    return globalShadowSwarm.sidecarFor(agentId).getCircuitState(Date.now()) === "closed" ? "active" : "circuit_open";
  };

  return { pathOs, steps, effects, radio, agentState };
}
