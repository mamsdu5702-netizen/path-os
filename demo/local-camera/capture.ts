/**
 * Local camera loop. Releases all tracks on stop or playback failure.
 */
import {
  MIN_SECONDS,
  roiMeanRgb,
  templateFromSignal,
  type PulseTemplate,
} from "./localPulse";

export type LivePulse = {
  bpm: number;
  snr: number;
  elapsedSec: number;
  waveform: number[];
  ready: boolean;
};

export class LocalCamera {
  private stream: MediaStream | null = null;
  private raf = 0;
  private r: number[] = [];
  private g: number[] = [];
  private b: number[] = [];
  private times: number[] = [];
  private lastLive: LivePulse = { bpm: 0, snr: 0, elapsedSec: 0, waveform: [], ready: false };

  constructor(
    readonly video: HTMLVideoElement,
    readonly canvas: HTMLCanvasElement,
  ) {}

  get live(): LivePulse {
    return this.lastLive;
  }

  async start(): Promise<void> {
    if (this.active) {
      await this.video.play().catch(() => {});
      if (this.active && this.video.videoWidth) return;
    }
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    this.stream = stream;
    this.video.srcObject = stream;
    this.video.muted = true;
    this.video.playsInline = true;
    try {
      await this.video.play();
    } catch (e) {
      this.stop();
      throw e;
    }
    const t0 = performance.now();
    while (!this.video.videoWidth) {
      if (performance.now() - t0 > 8000) {
        this.stop();
        throw new Error("Flux caméra pas prêt. Chrome, autorise la caméra, reste sur cette page.");
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
    const tick = (now: number) => {
      const sample = roiMeanRgb(this.video, this.canvas);
      if (sample) {
        this.r.push(sample.r);
        this.g.push(sample.g);
        this.b.push(sample.b);
        this.times.push(now);
        const cutoff = now - 16_000;
        while (this.times[0] !== undefined && this.times[0] < cutoff) {
          this.times.shift();
          this.r.shift();
          this.g.shift();
          this.b.shift();
        }
        const t = this.snapshot();
        const elapsed = this.times.length ? (now - this.times[0]!) / 1000 : 0;
        this.lastLive = {
          bpm: t?.bpm ?? 0,
          snr: t?.snr ?? 0,
          elapsedSec: elapsed,
          waveform: this.g.slice(-180),
          ready: elapsed >= MIN_SECONDS && t !== null,
        };
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  get active(): boolean {
    return !!this.stream && this.stream.getVideoTracks().some((t) => t.readyState === "live");
  }

  snapshot(minSeconds = MIN_SECONDS): PulseTemplate | null {
    return templateFromSignal(this.g, this.times, {
      lenient: true,
      minSeconds,
      r: this.r,
      b: this.b,
    });
  }

  ready(): boolean {
    return this.lastLive.ready;
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.r = [];
    this.g = [];
    this.b = [];
    this.times = [];
    this.lastLive = { bpm: 0, snr: 0, elapsedSec: 0, waveform: [], ready: false };
  }
}
