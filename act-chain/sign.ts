/**
 * Signatures de chaîne : clé de control-plane ML-DSA-65 (FIPS 204).
 * Distincte de la Pulse-Derived Key : le pouls conditionne l'émission du
 * maillon HEMO ; cette clé scelle le registre pour l'opposabilité LNE.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa";
import { randomId } from "../core/hash";
import { bytesToHex, hexToBytes } from "./hash";
import { ACT_CHAIN_DSA, type ActChainKey } from "./types";

export function generateActChainKey(): ActChainKey {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  seed.fill(0);
  return {
    publicKeyId: randomId(16),
    publicKey,
    secretKey,
    alg: ACT_CHAIN_DSA,
  };
}

export function signRecordHash(key: ActChainKey, recordHash: string): string {
  return bytesToHex(ml_dsa65.sign(key.secretKey, hexToBytes(recordHash)));
}

export function verifyRecordSignature(input: {
  publicKey: Uint8Array;
  recordHash: string;
  signature: string;
}): boolean {
  try {
    return ml_dsa65.verify(input.publicKey, hexToBytes(input.recordHash), hexToBytes(input.signature));
  } catch {
    return false;
  }
}
