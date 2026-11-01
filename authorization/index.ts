/**
 * PATH-OS authorization — jeton signé UNIQUEMENT si HEMO a validé.
 *
 * Façade sur Living Gate (challenge → issue → verify). Le jeton est :
 *  - signé et à TTL court par le serveur ;
 *  - lié à l'intention (agent + action + hash du payload) via `vault_id` :
 *    un jeton obtenu pour une action ne vaut pas pour une autre ;
 *  - consommé une fois (anti-rejeu persistant en base) ;
 *  - jamais une attestation démo.
 *
 * `authorize` exige un `HemoVerified` : le type ne se fabrique que via
 * `verifyHemoProof`.
 *
 * © 2026 ARTEK SAS — PATH™
 */
import type { ActionSealPayload } from "../ports/contracts";
import { sha256Hex } from "../core/hash";
import type { AuthzToken, HemoVerified } from "../core/types";

export interface GateClaims {
  action: string;
  vault_id: string | null;
  issued_at_ms: number;
  expires_at_ms: number;
  demo?: boolean;
}

/** Port on Living Gate — you implement issueLive/verify with server-drawn nonces. */
export interface LivingGatePort {
  issueLive(input: {
    action: string;
    vaultId: string;
    subject: string;
    seal: ActionSealPayload;
  }): Promise<{ ok: boolean; token?: string; production?: boolean; demo?: boolean; claims?: GateClaims; error?: string }>;
  verify(
    token: string,
    opts: { expectedAction: string; expectedVaultId: string },
  ): Promise<{
    ok: boolean;
    gate?: string;
    production?: boolean;
    demo?: boolean;
    remaining_ms?: number;
    claims?: GateClaims;
    error?: string;
  }>;
}

export type AuthzRefusal =
  | "ISSUE_FAILED"
  | "DEMO_ATTESTATION_REFUSED"
  | "VERIFY_FAILED"
  | "GATE_NOT_ALLOW"
  | "SCOPE_MISMATCH"
  | "EXPIRED";

export type AuthzResult = { ok: true; token: AuthzToken } | { ok: false; reason: AuthzRefusal; detail?: string };

export const scopeOf = (intentHash: string) => `pathos:${intentHash.slice(0, 48)}`;

export interface AuthorizationService {
  authorize(input: {
    intentHash: string;
    principalId: string;
    gateAction: string;
    hemo: HemoVerified;
    seal: ActionSealPayload;
  }): Promise<AuthzResult>;
}

export function createAuthorizationService(gate: LivingGatePort, now: () => number = Date.now): AuthorizationService {
  return {
    async authorize({ intentHash, principalId, gateAction, hemo, seal }) {
      // Le nonce du scellé doit être celui validé par HEMO (pas d'échange de scellé).
      if (!hemo || hemo.challengeNonce !== seal.action_nonce) {
        return { ok: false, reason: "ISSUE_FAILED", detail: "HEMO_SEAL_BINDING" };
      }
      const scope = scopeOf(intentHash);

      const issued = await gate.issueLive({ action: gateAction, vaultId: scope, subject: principalId, seal });
      if (!issued.ok || !issued.token) return { ok: false, reason: "ISSUE_FAILED", detail: issued.error };
      if (issued.production !== true || issued.demo === true || issued.claims?.demo === true) {
        return { ok: false, reason: "DEMO_ATTESTATION_REFUSED" };
      }

      const v = await gate.verify(issued.token, { expectedAction: gateAction, expectedVaultId: scope });
      if (!v.ok) return { ok: false, reason: "VERIFY_FAILED", detail: v.error };
      if (v.gate !== "ALLOW") return { ok: false, reason: "GATE_NOT_ALLOW", detail: v.gate };
      if (v.production !== true || v.demo === true || v.claims?.demo === true) {
        return { ok: false, reason: "DEMO_ATTESTATION_REFUSED" };
      }
      if (v.claims?.vault_id !== scope || v.claims?.action !== gateAction) return { ok: false, reason: "SCOPE_MISMATCH" };

      const issuedAtMs = v.claims.issued_at_ms;
      const expiresAtMs = v.claims.expires_at_ms;
      if (!(expiresAtMs > now())) return { ok: false, reason: "EXPIRED" };

      return {
        ok: true,
        token: {
          token: issued.token,
          tokenHash: await sha256Hex(issued.token),
          gateAction,
          scope,
          issuedAtMs,
          expiresAtMs,
          production: true,
        },
      };
    },
  };
}
