import type { FlightPhase } from '../types';

const NOISE_BUFFER_SECONDS = 4;
const MASTER_RAMP_SEC = 0.08;
const PARAM_TIME_CONSTANT_SEC = 0.35;

interface PhaseAcousticTarget {
  noiseGain: number;
  noiseLowpassHz: number;
  engineGain: number;
  engineLowpassHz: number;
  engineFreqHz: number;
}

const PHASE_TARGETS: Record<FlightPhase, PhaseAcousticTarget> = {
  BOARDING: {
    noiseGain: 0.22,
    noiseLowpassHz: 320,
    engineGain: 0.015,
    engineLowpassHz: 140,
    engineFreqHz: 62,
  },
  TAXI: {
    noiseGain: 0.3,
    noiseLowpassHz: 380,
    engineGain: 0.045,
    engineLowpassHz: 190,
    engineFreqHz: 74,
  },
  TAKEOFF_CLIMB: {
    noiseGain: 0.62,
    noiseLowpassHz: 760,
    engineGain: 0.14,
    engineLowpassHz: 340,
    engineFreqHz: 108,
  },
  CRUISE: {
    noiseGain: 0.48,
    noiseLowpassHz: 540,
    engineGain: 0.085,
    engineLowpassHz: 240,
    engineFreqHz: 88,
  },
  DESCENT: {
    noiseGain: 0.42,
    noiseLowpassHz: 460,
    engineGain: 0.055,
    engineLowpassHz: 200,
    engineFreqHz: 76,
  },
  LANDING: {
    noiseGain: 0.56,
    noiseLowpassHz: 640,
    engineGain: 0.11,
    engineLowpassHz: 290,
    engineFreqHz: 94,
  },
  ARRIVED: {
    noiseGain: 0.16,
    noiseLowpassHz: 280,
    engineGain: 0.008,
    engineLowpassHz: 130,
    engineFreqHz: 58,
  },
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Pure Web Audio API cabin ambience synthesizer.
 * Zero external audio assets: combines filtered brown/pink airflow noise,
 * detuned low-pass twin-engine harmonic hum, and dual-tone seatbelt chimes.
 */
export class CabinAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private chimeGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private noiseHighpass: BiquadFilterNode | null = null;
  private noiseLowpass: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;

  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineOscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private enabled = true;
  private chimesEnabled = true;
  private volume = 0.5;
  private running = false;
  private disposed = false;
  private startToken = 0;

  private currentPhase: FlightPhase = 'BOARDING';
  private currentAltitudeFt = 0;
  private currentSpeedKts = 0;

  private ensureContext(): AudioContext | null {
    if (this.disposed) return null;
    if (this.ctx) return this.ctx;

    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return null;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const masterGain = ctx.createGain();
      masterGain.gain.value = this.enabled ? this.volume : 0;
      masterGain.connect(ctx.destination);
      this.masterGain = masterGain;

      const chimeGain = ctx.createGain();
      chimeGain.gain.value = this.enabled && this.chimesEnabled ? this.volume : 0;
      chimeGain.connect(ctx.destination);
      this.chimeGain = chimeGain;

      this.noiseBuffer = this.createCabinNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  /**
   * Generates a seamlessly looped brown/pink hybrid noise buffer simulating
   * pressurized cabin air circulation without harsh high-frequency hiss.
   */
  private createCabinNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(sampleRate * NOISE_BUFFER_SECONDS));
    const buffer = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let brown = 0;
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;

      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        brown = (brown + 0.025 * white) / 1.025;

        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        const pink = (b0 + b1 + b2 + white * 0.015) * 0.85;

        data[i] = Math.max(-1, Math.min(1, brown * 2.1 + pink * 0.55));
      }

      // Crossfade tail into head so loop wrap is click-free.
      const fadeSamples = Math.min(Math.floor(sampleRate * 0.12), Math.floor(length / 4));
      for (let i = 0; i < fadeSamples; i++) {
        const t = i / fadeSamples;
        const tailIdx = length - fadeSamples + i;
        data[i] = data[i] * t + data[tailIdx] * (1 - t);
      }

      // Soft peak normalize
      let maxAbs = 0;
      for (let i = 0; i < length; i++) {
        const a = Math.abs(data[i]);
        if (a > maxAbs) maxAbs = a;
      }
      if (maxAbs > 0.001) {
        const scale = 0.72 / maxAbs;
        for (let i = 0; i < length; i++) {
          data[i] *= scale;
        }
      }
    }

    return buffer;
  }

  private buildAmbienceGraph(ctx: AudioContext): void {
    if (!this.masterGain || !this.noiseBuffer) return;

    const now = ctx.currentTime;

    // 1. Filtered pressurized airflow noise
    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = this.noiseBuffer;
    noiseSource.loop = true;

    const noiseHighpass = ctx.createBiquadFilter();
    noiseHighpass.type = 'highpass';
    noiseHighpass.frequency.setValueAtTime(52, now);
    noiseHighpass.Q.value = 0.7;

    const noiseLowpass = ctx.createBiquadFilter();
    noiseLowpass.type = 'lowpass';
    noiseLowpass.frequency.setValueAtTime(PHASE_TARGETS[this.currentPhase].noiseLowpassHz, now);
    noiseLowpass.Q.value = 0.55;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);

    noiseSource.connect(noiseHighpass);
    noiseHighpass.connect(noiseLowpass);
    noiseLowpass.connect(noiseGain);
    noiseGain.connect(this.masterGain);

    // 2. Twin-engine harmonic hum (two slightly detuned fundamentals + soft sub-harmonic)
    const target = PHASE_TARGETS[this.currentPhase];
    const engineOscA = ctx.createOscillator();
    engineOscA.type = 'sine';
    engineOscA.frequency.setValueAtTime(target.engineFreqHz, now);

    const engineOscB = ctx.createOscillator();
    engineOscB.type = 'triangle';
    engineOscB.frequency.setValueAtTime(target.engineFreqHz * 1.022, now);

    const engineOscSub = ctx.createOscillator();
    engineOscSub.type = 'sine';
    engineOscSub.frequency.setValueAtTime(target.engineFreqHz * 0.5, now);

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.setValueAtTime(target.engineLowpassHz, now);
    engineFilter.Q.value = 0.9;

    const engineGain = ctx.createGain();
    engineGain.gain.setValueAtTime(0.0001, now);

    engineOscA.connect(engineFilter);
    engineOscB.connect(engineFilter);
    engineOscSub.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(this.masterGain);

    noiseSource.start(now);
    engineOscA.start(now);
    engineOscB.start(now);
    engineOscSub.start(now);

    this.noiseSource = noiseSource;
    this.noiseHighpass = noiseHighpass;
    this.noiseLowpass = noiseLowpass;
    this.noiseGain = noiseGain;

    this.engineOscA = engineOscA;
    this.engineOscB = engineOscB;
    this.engineOscSub = engineOscSub;
    this.engineFilter = engineFilter;
    this.engineGain = engineGain;
    this.running = true;
  }

  private teardownAmbienceGraph(): void {
    const stopAndDisconnect = (node: AudioScheduledSourceNode | null) => {
      if (!node) return;
      try {
        node.stop();
      } catch {
        // Already stopped or never started
      }
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    };

    const disconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // Already disconnected
      }
    };

    stopAndDisconnect(this.noiseSource);
    disconnect(this.noiseHighpass);
    disconnect(this.noiseLowpass);
    disconnect(this.noiseGain);

    stopAndDisconnect(this.engineOscA);
    stopAndDisconnect(this.engineOscB);
    stopAndDisconnect(this.engineOscSub);
    disconnect(this.engineFilter);
    disconnect(this.engineGain);

    this.noiseSource = null;
    this.noiseHighpass = null;
    this.noiseLowpass = null;
    this.noiseGain = null;

    this.engineOscA = null;
    this.engineOscB = null;
    this.engineOscSub = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.running = false;
  }

  private applyGainTargets(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const masterLevel = this.enabled ? this.volume : 0;
    const chimeLevel = this.enabled && this.chimesEnabled ? this.volume : 0;

    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(masterLevel, now, MASTER_RAMP_SEC);
    }
    if (this.chimeGain) {
      this.chimeGain.gain.cancelScheduledValues(now);
      this.chimeGain.gain.setTargetAtTime(chimeLevel, now, MASTER_RAMP_SEC);
    }
  }

  private applyPhaseTargets(): void {
    if (!this.ctx || !this.running) return;
    const now = this.ctx.currentTime;
    const base = PHASE_TARGETS[this.currentPhase];

    const altRatio = clamp01(this.currentAltitudeFt / 40000);
    const speedRatio = clamp01(this.currentSpeedKts / 520);

    // Subtle modulation based on live altitude & speed
    const targetNoiseGain = base.noiseGain * (0.86 + speedRatio * 0.24);
    const targetNoiseLowpass = base.noiseLowpassHz + speedRatio * 140 - altRatio * 55;
    const targetEngineGain = base.engineGain * (0.88 + speedRatio * 0.22);
    const targetEngineLowpass = base.engineLowpassHz + speedRatio * 60;
    const targetEngineFreq = base.engineFreqHz + speedRatio * 12;

    if (this.noiseGain) {
      this.noiseGain.gain.setTargetAtTime(targetNoiseGain, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.noiseLowpass) {
      this.noiseLowpass.frequency.setTargetAtTime(
        Math.max(180, Math.min(1100, targetNoiseLowpass)),
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.engineGain) {
      this.engineGain.gain.setTargetAtTime(targetEngineGain, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.engineFilter) {
      this.engineFilter.frequency.setTargetAtTime(
        Math.max(100, Math.min(480, targetEngineLowpass)),
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.engineOscA) {
      this.engineOscA.frequency.setTargetAtTime(targetEngineFreq, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.engineOscB) {
      this.engineOscB.frequency.setTargetAtTime(
        targetEngineFreq * 1.022,
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.engineOscSub) {
      this.engineOscSub.frequency.setTargetAtTime(
        targetEngineFreq * 0.5,
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    const token = ++this.startToken;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Autoplay policy blocked resume until a user gesture occurs.
      }
    }

    if (this.disposed || token !== this.startToken) return;

    if (!this.running) {
      this.buildAmbienceGraph(ctx);
    }

    this.applyGainTargets();
    this.applyPhaseTargets();
  }

  stop(): void {
    this.startToken++;
    this.teardownAmbienceGraph();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = Boolean(enabled);
    this.applyGainTargets();
  }

  setVolume(volume: number): void {
    this.volume = clamp01(volume);
    this.applyGainTargets();
  }

  setChimesEnabled(enabled: boolean): void {
    this.chimesEnabled = Boolean(enabled);
    this.applyGainTargets();
  }

  updatePhase(phase: FlightPhase, altitudeFt: number, speedKts: number): void {
    this.currentPhase = phase;
    this.currentAltitudeFt = Number.isFinite(altitudeFt) ? Math.max(0, altitudeFt) : 0;
    this.currentSpeedKts = Number.isFinite(speedKts) ? Math.max(0, speedKts) : 0;
    this.applyPhaseTargets();
  }

  playSeatbeltChime(double = false): void {
    if (this.disposed || !this.enabled || !this.chimesEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.chimeGain) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore autoplay rejection
      });
    }

    const baseTime = ctx.currentTime + 0.02;
    const pairs = double ? [0, 1.05] : [0];

    for (const offset of pairs) {
      this.scheduleChimeTone(ctx, this.chimeGain, 659.25, baseTime + offset, 0.72, 0.24);
      this.scheduleChimeTone(ctx, this.chimeGain, 523.25, baseTime + offset + 0.34, 0.95, 0.22);
    }
  }

  private scheduleChimeTone(
    ctx: AudioContext,
    destination: AudioNode,
    freqHz: number,
    startTime: number,
    durationSec: number,
    peakGain: number,
  ): void {
    const oscFund = ctx.createOscillator();
    oscFund.type = 'sine';
    oscFund.frequency.setValueAtTime(freqHz, startTime);

    const oscOvertone = ctx.createOscillator();
    oscOvertone.type = 'sine';
    oscOvertone.frequency.setValueAtTime(freqHz * 2, startTime);

    const overtoneGain = ctx.createGain();
    overtoneGain.gain.setValueAtTime(0.18, startTime);
    overtoneGain.gain.exponentialRampToValueAtTime(0.001, startTime + durationSec * 0.45);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

    oscFund.connect(env);
    oscOvertone.connect(overtoneGain);
    overtoneGain.connect(env);
    env.connect(destination);

    const endTime = startTime + durationSec + 0.05;
    oscFund.start(startTime);
    oscOvertone.start(startTime);
    oscFund.stop(endTime);
    oscOvertone.stop(endTime);

    oscFund.onended = () => {
      try {
        oscFund.disconnect();
        oscOvertone.disconnect();
        overtoneGain.disconnect();
        env.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.startToken++;
    this.teardownAmbienceGraph();

    try {
      this.masterGain?.disconnect();
      this.chimeGain?.disconnect();
    } catch {
      // Ignore
    }
    this.masterGain = null;
    this.chimeGain = null;
    this.noiseBuffer = null;

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {
        // Ignore close errors
      });
    }
  }
}
