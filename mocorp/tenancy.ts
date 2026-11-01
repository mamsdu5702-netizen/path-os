/**
 * MOCorp — tenancy : organisations, clés API, quotas, packs par tenant.
 * L'isolation du ledger est structurelle (chaîne par `tenantId`, cf. audit-ledger).
 *
 * Le quota ici est un limiteur local (par instance) : il protège le control
 * plane, it is not a proof. Durable tenancy = your hashed API keys and quotas.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { Admission } from "../control-plane";
import { sha256Hex } from "../core/hash";
import type { PolicyPack } from "../core/types";
import { POLICY_PACK_CATALOG } from "./policyPacks";

export interface Tenant {
  id: string;
  name: string;
  status: "active" | "suspended";
  policyPackIds: string[];
  quotas: { eventsPerMinute: number };
  /** Empreintes des clés API — jamais les clés. */
  apiKeyHashes: string[];
}

export interface TenantRegistry {
  byId(id: string): Promise<Tenant | null>;
  byApiKeyHash(hash: string): Promise<Tenant | null>;
}

export class InMemoryTenantRegistry implements TenantRegistry {
  constructor(private readonly tenants: Tenant[]) {}
  async byId(id: string) {
    return this.tenants.find((t) => t.id === id) ?? null;
  }
  async byApiKeyHash(hash: string) {
    return this.tenants.find((t) => t.apiKeyHashes.includes(hash)) ?? null;
  }
}

export const hashApiKey = (key: string) => sha256Hex(`pathos.apikey.v1|${key}`);

/** Un tenant suspendu ne se résout pas : la clé API ne vaut plus rien. */
export async function resolveTenant(registry: TenantRegistry, apiKey: string): Promise<Tenant | null> {
  if (!apiKey) return null;
  const t = await registry.byApiKeyHash(await hashApiKey(apiKey));
  return t && t.status === "active" ? t : null;
}

export function createQuotaMeter(now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return {
    allow(tenantId: string, perMinute: number): boolean {
      const t = now();
      const recent = (hits.get(tenantId) ?? []).filter((x) => t - x < 60_000);
      if (recent.length >= perMinute) {
        hits.set(tenantId, recent);
        return false;
      }
      recent.push(t);
      hits.set(tenantId, recent);
      return true;
    },
  };
}

export function createAdmission(opts: {
  registry: TenantRegistry;
  meter?: ReturnType<typeof createQuotaMeter>;
}): Admission {
  const meter = opts.meter ?? createQuotaMeter();
  return async ({ tenantId }) => {
    const t = await opts.registry.byId(tenantId);
    if (!t) return { ok: false, reason: "UNKNOWN_TENANT" };
    if (t.status !== "active") return { ok: false, reason: "TENANT_SUSPENDED" };
    if (!meter.allow(tenantId, t.quotas.eventsPerMinute)) return { ok: false, reason: "QUOTA_EXCEEDED" };
    return { ok: true };
  };
}

/** Packs du tenant, depuis le catalogue (ids inconnus ignorés : le socle reste appliqué). */
export function createPacksFor(opts: {
  registry: TenantRegistry;
  catalog?: Record<string, PolicyPack>;
}): (tenantId: string) => Promise<PolicyPack[]> {
  const catalog = opts.catalog ?? POLICY_PACK_CATALOG;
  return async (tenantId) => {
    const t = await opts.registry.byId(tenantId);
    return (t?.policyPackIds ?? []).map((id) => catalog[id]).filter((p): p is PolicyPack => !!p);
  };
}
