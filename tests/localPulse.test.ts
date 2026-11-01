import { describe, expect, it } from "vitest";
import {
  autocorrBpm,
  cosine,
  matchOwner,
  strangerTemplate,
  templateFromSignal,
  zscore,
} from "../demo/local-camera/localPulse";

function sine(bpm: number, fps = 30, sec = 6.5) {
  const n = Math.round(fps * sec);
  const green: number[] = [];
  const times: number[] = [];
  const f = bpm / 60;
  for (let i = 0; i < n; i++) {
    times.push(i * (1000 / fps));
    green.push(118 + 5 * Math.sin(2 * Math.PI * f * (i / fps)));
  }
  return { green, times };
}

describe("demo-grade local pulse (not Pulse-Derived Key)", () => {
  it("estimates BPM of a clean sinusoid", () => {
    const xs = sine(72).green.map((g, i) => g - 118);
    const { bpm, snr } = autocorrBpm(xs, 30);
    expect(bpm).toBeGreaterThan(64);
    expect(bpm).toBeLessThan(80);
    expect(snr).toBeGreaterThan(1.2);
  });

  it("same template unlocks; phase-shifted stranger is rejected", () => {
    const { green, times } = sine(68);
    const owner = templateFromSignal(green, times);
    expect(owner).not.toBeNull();
    if (!owner) return;
    expect(matchOwner(owner, owner).verdict).toBe("unlock");
    const stranger = strangerTemplate(owner);
    expect(matchOwner(owner, stranger).verdict).toBe("reject");
    expect(Math.abs(cosine(owner.waveform, stranger.waveform))).toBeLessThan(0.45);
  });

  it("no enrolled owner cannot unlock", () => {
    const { green, times } = sine(70);
    const probe = templateFromSignal(green, times)!;
    expect(matchOwner(null, probe).verdict).toBe("no_owner");
  });

  it("z-scored identical vectors have cosine 1", () => {
    const a = zscore(new Float32Array([1, 2, 3, 4]));
    expect(cosine(a, a)).toBeCloseTo(1, 5);
  });
});
