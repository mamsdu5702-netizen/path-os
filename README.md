# PATH-OS

**No critical act without a living human.**

Apache 2.0 · ARTEK SAS · PATH™

An AI agent may see. It may not act alone.

1. **See** the intention (tool call, payment, physical command).
2. **Bind** a bounded human mandate (who, what, how long).
3. **Refuse** everything outside the frame.

This repository is the **control plane**. Clone it, fork it, wire it to your agents.

It is **not** the 2BIB clinical app, **not** Pulse-Derived Key, **not** a face database, **not** a Windows unlock.

## What can I do if I land here? (developer)

| In the next… | You can… |
|---|---|
| **2 minutes** | Clone, `npm install`, run `npx tsx examples/hello.ts` — see a critical payment stop (`human_required`), then pass with a **simulated** proof (tests only). |
| **5 minutes** | Run `npm test` — risk engine, mandate, ledger, fail-closed paths. |
| **10 minutes** | Run `npm run demo` — enroll **your** pulse on **your** webcam, watch an agent freeze a transfer until you prove life, refuse a stranger. |
| **Same day** | Import `createPathOs` in your agent stack; implement `LivingGatePort` (server nonce + one-shot); put `pathOs.act` **before** any money / tool / robot command. |
| **Physical AI** | Map robot intents through `physical-adapter/` → `kind: "physical_command"` (always critical). No motors move from this repo — you plug the executor after a living seal. |

You **cannot** (and should not expect to): unlock Windows, store faces in the cloud, drive Isaac motors from this clone alone, or treat the in-tab demo as production identity.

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

Chrome opens `http://127.0.0.1:5173`. Allow the camera. Face the light 6 seconds. Enroll your pulse. The agent tries a $12,000 transfer and stops (`human_required`). Prove with your pulse → it goes through. “Fake a stranger” → refused.

Nothing is sent to ARTEK. The gate is in this tab. Demo-grade local rPPG — not Pulse-Derived Key.

Production identity + hosted server nonces = ARTEK product (license / subscription).

## Use it in your own project

The package is not on the npm registry yet. Install it straight from this repository:

```bash
npm i github:mamsdu5702-netizen/path-os
```

It ships TypeScript sources: run it with `tsx`, Vite, Bun or Deno.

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

### Going to production

The open core is free and stays free (Apache 2.0). When you want to plug it into your own stack without guessing:

**[Get the ANCOR Kit — 49 € incl. tax, one-time →](https://2bibhealth.com/ancor?offer=kit#commander)**

On that page, go to **Order** and pick **ANCOR Kit — plug in yourself**. Integration guide, sandbox, PATH-OS SDK and go-live checklist, delivered by email right after payment. 90-day access, 14-day refund. Paid by card through Stripe, invoice included.

Need the Living Gate hosted for you (API key, quota, human approval page, fail-closed verify)?

**[Start Hosted Living Gate — 14-day free trial →](https://2bibhealth.com/path-os/gate#subscribe)**

Builder €49 / month or Team €199 / month (incl. tax). Card required at signup; cancel anytime. Not a physical grant.

Need a pilot on a robot cell or an agent fleet instead? Same ANCOR page: 14-day pilot, audit, or on-site day.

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

## Physical AI (robots, actuators, Station F / NVIDIA)

NVIDIA / Isaac / Omniverse make the robot **move**. PATH-OS is the **brake**: no physical command leaves the control plane without a living human seal.

**Fail-closed before the act** (`before_act`): if the living proof is missing, stale, or wrong → the physical command **does not run**. There is no “try anyway.” That is the product.

Wire your stack like this:

```text
Perception / policy (your agent, Isaac, etc.)
        ↓  intended physical act
PATH-OS  before_act  →  Living Gate (one-shot)  →  mandate + ledger
        ↓  only if sealed
physical-adapter  →  robot / PLC / gateway
```

See `physical-adapter/` and `ports/contracts.ts`. PATH-OS never drives the motors itself — it refuses or releases the act.

## License

Apache License 2.0. Trademarks (PATH™, ANCOR, Living Gate, Pulse-Derived Key) stay with ARTEK SAS. See `LICENSE` and `NOTICE`.

Report vulnerabilities privately: **contact@2bibhealth.com** — see `SECURITY.md`.
