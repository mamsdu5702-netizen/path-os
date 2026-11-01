/**
 * PATH-OS core — hachage canonique. Aucune dépendance applicative : ce module
 * doit rester utilisable sans Supabase ni navigateur (WebCrypto uniquement).
 * © 2026 ARTEK SAS — PATH™
 */

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** JSON à clés triées, `undefined` ignoré : même objet logique → même hash. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function hashPayload(payload: unknown): Promise<string> {
  return sha256Hex(`pathos.payload.v1|${canonicalJson(payload ?? null)}`);
}

export function randomId(bytes = 12): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return Array.from(b).map((v) => v.toString(16).padStart(2, "0")).join("");
}

/**
 * Hash d'intention : ce que l'humain autorise réellement. Exclut tout
 * horodatage pour qu'une même intention se re-calcule à l'identique au moment
 * où la preuve HEMO arrive (flux sans état serveur côté PATH-OS).
 */
export function intentHashOf(i: {
  tenantId: string;
  agentId: string;
  principalId: string;
  action: string;
  payloadHash: string;
  amountUsd?: number;
}): Promise<string> {
  return sha256Hex(`pathos.intent.v1|${canonicalJson(i)}`);
}
