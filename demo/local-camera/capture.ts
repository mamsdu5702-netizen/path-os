/**
 * Local camera loop. Releases all tracks on stop or playback failure.
 */
import {
  MIN_SECONDS,
  roiMeanGreen,
  templateFromSignal,
  type PulseTemplate,
} from "./localPulse";

export type LivePulse = {
  bpm: number;
  snr: number;
  elapsedSec: number;
  waveform: number[];
};

export class LocalCamera {
  private stream: MediaStream | null = null;
  private raf = 0;
  private green: number[] = [];
  private times: number[] = [];
  private lastLive: LivePulse = { bpm: 0, snr: 0, elapsedSec: 0, waveform: [] };

  constructor(
    readonly video: HTMLVideoElement,
    readonly canvas: HTMLCanvasElement,
  ) {}

  get live(): LivePulse {
    return this.lastLive;
  }

  async start(): Promise<void> {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    this.stream = stream;
    this.video.srcObject = stream;
    try {
      await this.video.play();
    } catch (e) {
      this.stop();
      throw e;
    }
    const tick = (now: number) => {
      const sample = roiMeanGreen(this.video, this.canvas);
      if (sample) {
        this.green.push(sample.green);
        this.times.push(now);
        const cutoff = now - 16_000;
        while (this.times[0] !== undefined && this.times[0] < cutoff) {
          this.times.shift();
          this.green.shift();
        }
        const t = templateFromSignal(this.green, this.times);
        const elapsed = this.times.length ? (now - this.times[0]!) / 1000 : 0;
        this.lastLive = {
          bpm: t?.bpm ?? 0,
          snr: t?.snr ?? 0,
          elapsedSec: elapsed,
          waveform: this.green.slice(-180),
        };
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  snapshot(): PulseTemplate | null {
    return templateFromSignal(this.green, this.times);
  }

  ready(): boolean {
    return this.lastLive.elapsedSec >= MIN_SECONDS && this.snapshot() !== null;
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.green = [];
    this.times = [];
    this.lastLive = { bpm: 0, snr: 0, elapsedSec: 0, waveform: [] };
  }
}
