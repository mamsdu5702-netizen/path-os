/**
 * PATH-OS observability — ingestion d'événements agents (OpenTelemetry).
 *
 * Observer ≠ autoriser : un événement ingéré ne débloque jamais rien. Le point
 * d'application reste `controlPlane.act`. Ici : normaliser, stocker (borné),
 * diffuser aux puits (export OTLP, dashboard…).
 *
 * © 2026 ARTEK SAS — PATH™
 */
import { hashPayload, randomId } from "../core/hash";
import type { AgentEvent, AgentEventKind, OtelContext } from "../core/types";

// ── Normalisation OTLP/JSON ──────────────────────────────────────────────────

type OtlpValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean };
type OtlpAttrs = Record<string, string | number | boolean> | Array<{ key: string; value: OtlpValue }>;

export interface OtelSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  attributes?: OtlpAttrs;
}

function flattenAttrs(attrs: OtlpAttrs | undefined): Record<string, string | number | boolean> {
  if (!attrs) return {};
  if (!Array.isArray(attrs)) return attrs;
  const out: Record<string, string | number | boolean> = {};
  for (const { key, value } of attrs) {
    const v = value.stringValue ?? value.boolValue ?? value.doubleValue ?? (value.intValue != null ? Number(value.intValue) : undefined);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const nano = (v: string | number | undefined): number | undefined => (v == null ? undefined : Number(v) / 1e6);

/**
 * Span OTel → AgentEvent. Conventions GenAI (`gen_ai.*`) + attributs `pathos.*`.
 * Retourne null si l'identité (tenant / agent / principal) manque : un span
 * anonyme n'est pas attribuable, donc pas ingérable.
 */
export async function normalizeOtelSpan(
  span: OtelSpan,
  defaults: { tenantId?: string; principalId?: string } = {},
): Promise<AgentEvent | null> {
  const a = flattenAttrs(span.attributes);
  const tenantId = str(a["pathos.tenant_id"]) ?? defaults.tenantId;
  const agentId = str(a["pathos.agent_id"]) ?? str(a["gen_ai.agent.id"]);
  const principalId = str(a["pathos.principal_id"]) ?? defaults.principalId;
  if (!tenantId || !agentId || !principalId) return null;

  const op = str(a["gen_ai.operation.name"]);
  const declared = str(a["pathos.kind"]) as AgentEventKind | undefined;
  const kind: AgentEventKind =
    declared ?? (op === "execute_tool" ? "tool_call" : op ? "model_call" : "trace");

  const startMs = nano(span.startTimeUnixNano);
  const endMs = nano(span.endTimeUnixNano);

  const otel: OtelContext = {
    traceId: span.traceId,
    spanId: span.spanId,
    parentSpanId: span.parentSpanId,
  };

  return {
    eventId: randomId(),
    tenantId,
    agentId,
    principalId,
    kind,
    action: (str(a["pathos.action"]) ?? span.name).toLowerCase(),
    payloadHash: str(a["pathos.payload_hash"]) ?? (await hashPayload({ trace: span.traceId, span: span.spanId })),
    amountUsd: num(a["pathos.amount_usd"]),
    costUsd: num(a["pathos.cost_usd"]),
    latencyMs: startMs != null && endMs != null ? Math.max(0, endMs - startMs) : undefined,
    model: str(a["gen_ai.request.model"]),
    dataRegion: str(a["pathos.data_region"]),
    atMs: endMs ?? startMs ?? Date.now(),
    otel,
  };
}

// ── Bus d'événements ─────────────────────────────────────────────────────────

export type EventSink = (event: AgentEvent) => void;

export interface Observability {
  record(event: AgentEvent): void;
  recent(tenantId: string, agentId?: string, limit?: number): AgentEvent[];
  subscribe(sink: EventSink): () => void;
  size(): number;
}

/** Magasin borné (anneau) : pas de croissance mémoire non maîtrisée. */
export function createObservability(opts: { capacity?: number } = {}): Observability {
  const capacity = opts.capacity ?? 10_000;
  const ring: AgentEvent[] = [];
  const sinks = new Set<EventSink>();

  return {
    record(event) {
      ring.push(event);
      if (ring.length > capacity) ring.splice(0, ring.length - capacity);
      for (const s of sinks) {
        try {
          s(event);
        } catch {
          /* un puits défaillant ne doit jamais bloquer l'ingestion */
        }
      }
    },
    recent(tenantId, agentId, limit = 100) {
      const out: AgentEvent[] = [];
      for (let i = ring.length - 1; i >= 0 && out.length < limit; i--) {
        const e = ring[i];
        if (e.tenantId === tenantId && (!agentId || e.agentId === agentId)) out.push(e);
      }
      return out;
    },
    subscribe(sink) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    size: () => ring.length,
  };
}
