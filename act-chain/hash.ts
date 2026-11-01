import { canonicalJson, sha256Hex } from "../core/hash";
import { ACT_CHAIN_SCHEMA, type ActLink, type ActLinkBody } from "./types";

export async function hashActLink(body: ActLinkBody): Promise<string> {
  return sha256Hex(`${ACT_CHAIN_SCHEMA}|${canonicalJson(body)}`);
}

export function hexToBytes(hex: string): Uint8Array {
  const n = hex.length / 2;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function linkBodyOf(link: ActLink): ActLinkBody {
  const {
    recordHash: _h,
    dsaAlg: _a,
    signature: _s,
    publicKeyId: _k,
    ...body
  } = link;
  return body;
}
