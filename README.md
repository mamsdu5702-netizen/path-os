# PATH-OS

**No critical act without a living human.**

Apache 2.0 · ARTEK SAS · PATH™

An AI agent may see. It may not act alone.

1. **See** the intention (tool call, payment, physical command).
2. **Bind** a bounded human mandate (who, what, how long).
3. **Refuse** everything outside the frame.

This repository is the **control plane**. Clone it, fork it, wire it to your agents.

It is **not** the 2BIB clinical app, **not** Pulse-Derived Key, **not** a face database, **not** a Windows unlock.

## Install

```bash
git clone https://github.com/mamsdu5702-netizen/path-os.git
cd path-os
npm install
npm test
npx tsx examples/hello.ts
```

## Local camera demo (the wow — on YOUR machine)

A `localhost` link from someone else (Paris, Metz, a founder laptop) **cannot** work in New York. That URL is their computer. You run the demo **here**:

```bash
npm run demo
```

Chrome opens `http://127.0.0.1:5173`. Allow the camera. Enroll *your* pulse (~8s). The agent tries a $12,000 transfer and stops (`human_required`). Prove with your pulse → it goes through. “Fake a stranger” → refused.

Nothing is sent to ARTEK, Lovable, or GitHub. The gate is in this tab (not a production Living Gate). The matcher is demo-grade green-channel rPPG — **not** Pulse-Derived Key, **not** opposable, **not** a face template.

Production identity + hosted server nonces = ARTEK product (license / subscription).

```ts
import { createPathOs } from "@artek/path-os";

const pathOs = createPathOs({
  tenant: { tenantId: "acme" },
  gate, // you implement LivingGatePort: server-drawn nonce, one-shot token
  executor: async ({ event }) => {
    // your side effects. PATH-OS never moves money or a robot by itself.
    return { ok: true };
  },
});

const r = await pathOs.act({ agentId, principalId, action: "payments.transfer.create", payload });
if (r.status === "human_required") {
  const proof = await yourCameraAndServerSeal();
  await pathOs.act(sameRequest, proof);
}
```

## What is real vs not

| Piece | Status |
|---|---|
| Risk engine, routing, mandate, ledger, HEMO contract | This repo |
| Camera rPPG + Pulse-Derived Key | **Yours / ARTEK product — not here** |
| Living Gate | **You** plug a port: nonce from **your** server, anti-replay in **your** DB |
| Helvia demo | Fictional company — no money, no robot |
| CSI / Wi-Fi presence | Hardware required; missing ⇒ unavailable, never faked |
| Simulated gate (`demo/simulatedGate.ts`) | Tests only. Zero value in production |
| Local camera demo (`npm run demo`) | Your webcam, in-tab gate, demo-grade rPPG. Zero ARTEK servers |

## Living Gate (required for production)

A compatible gate:

- draws the nonce **on the server** (never the browser);
- issues a **one-shot** token;
- persists anti-replay.

Client-minted nonces are rejected.

## License

Apache License 2.0. Trademarks (PATH™, ANCOR, Living Gate, Pulse-Derived Key) stay with ARTEK SAS. See `LICENSE` and `NOTICE`.

Report vulnerabilities privately: **contact@2bibhealth.com** — see `SECURITY.md`.
