/**
 * Local wow loop: camera stays on this machine. PATH-OS still refuses
 * the $12k transfer until a living proof is supplied.
 */
import { createPathOs } from "../../sdk";
import { SimulatedLivingGate } from "../simulatedGate";
import { LocalCamera } from "./capture";
import { MIN_SECONDS, matchOwner, strangerTemplate, type PulseTemplate } from "./localPulse";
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
    push(`exécuté ${event.action} · aucun argent bougé`, "ok");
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
let wanted = false;
let uiTimer = 0;
let away = false;
let resuming = false;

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
  const left = Math.max(0, MIN_SECONDS - live.elapsedSec);
  const bpm = live.bpm ? `${Math.round(live.bpm)} bpm` : "stabilisation…";
  if (enrolled) {
    const probe = camera.snapshot(2);
    const present = probe !== null && live.elapsedSec >= 1.2;
    if (present && away) {
      away = false;
      push("de retour · caméra relancée", "ok");
    }
    if (!present && !away && live.elapsedSec >= 2) {
      away = true;
      push("hors cadre · agent gelé", "bad");
    }
    vitals.textContent = present
      ? `${bpm} · tu es là`
      : "Hors cadre — reviens face à l’écran, la caméra se relance";
  } else if (!live.elapsedSec) {
    vitals.textContent = "Caméra allumée — mets-toi face à la lumière";
  } else if (left > 0) {
    vitals.textContent = `Tiens-toi face à la caméra · ${live.elapsedSec.toFixed(0)} / ${MIN_SECONDS} s`;
  } else {
    vitals.textContent = `${bpm} · prêt — enregistre ton pouls`;
  }
  paintWave(live.waveform);
  btnEnroll.disabled = !camera.ready();
}

async function openCam() {
  wanted = true;
  hint.textContent = "Autorise la caméra. Reste 6 secondes face à l’écran, lumière sur le visage.";
  try {
    await camera.start();
    btnEnroll.disabled = true;
    window.clearInterval(uiTimer);
    uiTimer = window.setInterval(refreshLive, 120);
    const track = camera.video.srcObject instanceof MediaStream
      ? camera.video.srcObject.getVideoTracks()[0]
      : undefined;
    track?.addEventListener("ended", () => {
      if (wanted && document.visibilityState === "visible") void resumeCam();
    });
    if (!resuming) push("caméra locale · rien ne part d’ici");
  } catch (e) {
    hint.textContent =
      e instanceof Error ? e.message : "Caméra bloquée. Chrome, autorise la caméra, reste sur cette page.";
  }
}

async function resumeCam() {
  if (!wanted || resuming) return;
  resuming = true;
  try {
    await camera.video.play().catch(() => {});
    if (!camera.active) {
      push("retour à l’écran · caméra relancée");
      await openCam();
    }
  } finally {
    resuming = false;
  }
}

function stopCam() {
  wanted = false;
  window.clearInterval(uiTimer);
  camera.stop();
  vitals.textContent = "Caméra éteinte";
  paintWave([]);
  btnEnroll.disabled = true;
}

function enroll() {
  const t = camera.snapshot();
  if (!t) {
    hint.textContent = "Pas encore de signal. Face à la caméra, lumière, 6 secondes, sans bouger.";
    return;
  }
  enrolled = t;
  btnPay.disabled = false;
  btnProve.disabled = false;
  btnStranger.disabled = false;
  push(`pouls enregistré${t.bpm ? ` · ${Math.round(t.bpm)} bpm` : ""} · reste dans la RAM`, "ok");
  hint.textContent = "Tente le virement : ça bloque. Puis prouve avec ton pouls.";
  refreshLive();
}

async function tryPay() {
  const r = await pathOs.act(req);
  if (r.status === "human_required") {
    push("humain exigé · 12 000 $ gelés", "bad");
    hint.textContent = "L’agent s’est arrêté. Prouve que c’est toi.";
    return;
  }
  push(`${r.status}${"reason" in r && r.reason ? ` · ${r.reason}` : ""}`);
}

async function prove(probe: PulseTemplate | null, label: string) {
  if (!enrolled) {
    hint.textContent = "Enregistre d’abord ton pouls.";
    return;
  }
  if (!probe) {
    hint.textContent = "Pas de pouls utilisable. Recadre-toi, puis réessaie.";
    return;
  }
  const ownerMatch = matchOwner(enrolled, probe);
  const proof = pulseProof(gate, { principalId: PRINCIPAL, ownerMatch, probe });
  const r = await pathOs.act(req, proof);
  if (r.status === "executed") {
    push(`${label} : ${ownerMatch.verdict} → virement autorisé`, "ok");
    hint.textContent = "C’est le geste. En production, l’extracteur et le sceau serveur sont ARTEK.";
    return;
  }
  const detail = "detail" in r ? String(r.detail ?? r.status) : r.status;
  push(`${label} : ${ownerMatch.verdict} → ${r.status} ${detail}`, "bad");
}

btnOpen.addEventListener("click", () => void openCam());
btnStop.addEventListener("click", stopCam);
btnEnroll.addEventListener("click", enroll);
btnPay.addEventListener("click", () => void tryPay());
btnProve.addEventListener("click", () => void prove(camera.snapshot(), "toi"));
btnStranger.addEventListener("click", () => {
  if (!enrolled) return;
  void prove(strangerTemplate(enrolled), "étranger");
});

push("prêt · ouvre la caméra, 6 s, enregistre ton pouls");
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void resumeCam();
});
window.addEventListener("focus", () => void resumeCam());
window.addEventListener("pageshow", () => void resumeCam());
window.addEventListener("beforeunload", stopCam);
