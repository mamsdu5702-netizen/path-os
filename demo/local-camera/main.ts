/**
 * Local wow loop: camera stays on this machine. PATH-OS still refuses
 * the $12k transfer until a living proof is supplied.
 */
import { createPathOs } from "../../sdk";
import { SimulatedLivingGate } from "../simulatedGate";
import { LocalCamera } from "./capture";
import { matchOwner, strangerTemplate, type PulseTemplate } from "./localPulse";
import { pulseProof } from "./proof";

const PRINCIPAL = "you";
const video = document.querySelector<HTMLVideoElement>("#cam")!;
const sample = document.querySelector<HTMLCanvasElement>("#sample")!;
const wave = document.querySelector<HTMLCanvasElement>("#wave")!;
const vitals = document.querySelector("#vitals")!;
const logEl = document.querySelector("#log")!;
const hint = document.querySelector("#hint")!;
const btnOpen = document.querySelector<HTMLButtonElement>("#open")!;
const btnEnroll = document.querySelector<HTMLButtonElement>("#enroll")!;
const btnStop = document.querySelector<HTMLButtonElement>("#stop")!;
const btnPay = document.querySelector<HTMLButtonElement>("#pay")!;
const btnProve = document.querySelector<HTMLButtonElement>("#prove")!;
const btnStranger = document.querySelector<HTMLButtonElement>("#stranger")!;

const camera = new LocalCamera(video, sample);
const gate = new SimulatedLivingGate();
const pathOs = createPathOs({
  tenant: { tenantId: "local-demo" },
  gate,
  requireOpposableAudit: false,
  executor: async ({ event }) => {
    push(`executed ${event.action} · no money moved`, "ok");
    return { ok: true };
  },
});

const req = {
  agentId: "clerk",
  principalId: PRINCIPAL,
  action: "payments.transfer.create",
  amountUsd: 12_000,
  payload: { to: "vendor", amount: 12_000 },
};

let enrolled: PulseTemplate | null = null;
let uiTimer = 0;

function push(text: string, kind: "ok" | "bad" | "" = "") {
  const li = document.createElement("li");
  if (kind) li.className = kind;
  li.textContent = text;
  logEl.prepend(li);
}

function paintWave(values: number[]) {
  const ctx = wave.getContext("2d");
  if (!ctx) return;
  const w = wave.width;
  const h = wave.height;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "#e23d2f";
  ctx.lineWidth = 2;
  ctx.beginPath();
  const n = Math.max(2, values.length);
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min || 1;
  values.forEach((v, i) => {
    const x = (i / (n - 1)) * w;
    const y = h - ((v - min) / span) * (h - 12) - 6;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

function refreshLive() {
  const live = camera.live;
  const bpm = live.bpm ? `${Math.round(live.bpm)} bpm` : "no pulse yet — face the light, hold still";
  const owner = enrolled ? "owner enrolled in this tab only" : "no owner yet";
  vitals.textContent = live.elapsedSec
    ? `${bpm} · ${live.elapsedSec.toFixed(1)}s · ${owner}`
    : `Camera on · ${owner}`;
  paintWave(live.waveform);
  btnEnroll.disabled = !camera.ready();
}

async function openCam() {
  hint.textContent = "";
  try {
    await camera.start();
    btnEnroll.disabled = true;
    window.clearInterval(uiTimer);
    uiTimer = window.setInterval(refreshLive, 120);
    push("camera local · stays on this machine");
  } catch (e) {
    hint.textContent = e instanceof Error ? e.message : "Camera blocked. Use Chrome, allow the camera, localhost only.";
  }
}

function stopCam() {
  window.clearInterval(uiTimer);
  camera.stop();
  vitals.textContent = "Camera off";
  paintWave([]);
  btnEnroll.disabled = true;
}

function enroll() {
  const t = camera.snapshot();
  if (!t) {
    hint.textContent = "Hold still, face the camera, wait until BPM appears (~8s).";
    return;
  }
  enrolled = t;
  btnPay.disabled = false;
  btnProve.disabled = false;
  btnStranger.disabled = false;
  push(`enrolled ${Math.round(t.bpm)} bpm · template stays in RAM`, "ok");
  hint.textContent = "Ask the agent to pay. It will stop. Then prove with your pulse.";
  refreshLive();
}

async function tryPay() {
  const r = await pathOs.act(req);
  if (r.status === "human_required") {
    push("human_required · $12,000 frozen until a living proof", "bad");
    hint.textContent = "The control plane did its job. Now prove it is you.";
    return;
  }
  push(`${r.status}${ "reason" in r && r.reason ? ` · ${r.reason}` : ""}`);
}

async function prove(probe: PulseTemplate | null, label: string) {
  if (!enrolled) {
    hint.textContent = "Enroll first.";
    return;
  }
  if (!probe) {
    hint.textContent = "No usable pulse yet. Wait for BPM, then retry.";
    return;
  }
  const ownerMatch = matchOwner(enrolled, probe);
  const proof = pulseProof(gate, { principalId: PRINCIPAL, ownerMatch, probe });
  const r = await pathOs.act(req, proof);
  if (r.status === "executed") {
    push(`${label}: ${ownerMatch.verdict} ${(ownerMatch.score * 100).toFixed(0)}% → transfer authorised`, "ok");
    hint.textContent = "Bluff moment. Production identity is Pulse-Derived Key + hosted Living Gate (paid).";
    return;
  }
  const detail = "detail" in r ? String(r.detail ?? r.status) : r.status;
  push(`${label}: ${ownerMatch.verdict} → ${r.status} ${detail}`, "bad");
}

btnOpen.addEventListener("click", () => void openCam());
btnStop.addEventListener("click", stopCam);
btnEnroll.addEventListener("click", enroll);
btnPay.addEventListener("click", () => void tryPay());
btnProve.addEventListener("click", () => void prove(camera.snapshot(), "owner"));
btnStranger.addEventListener("click", () => {
  if (!enrolled) return;
  void prove(strangerTemplate(enrolled), "stranger");
});

push("ready · clone this repo, run npm run demo on YOUR laptop");
window.addEventListener("pagehide", stopCam);
