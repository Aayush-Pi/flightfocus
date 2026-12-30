import type { AircraftEngineType, FlightPhase } from '../types';

const NOISE_BUFFER_SECONDS = 4;
const MASTER_RAMP_SEC = 0.08;
const SUSPEND_AFTER_FADE_MS = 260;
const PARAM_TIME_CONSTANT_SEC = 0.35;

interface PhaseAcousticTarget {
  noiseGain: number;
  noiseLowpassHz: number;
  engineGain: number;
  engineLowpassHz: number;
  engineFreqRatio: number;
}

const PHASE_TARGETS: Record<FlightPhase, PhaseAcousticTarget> = {
  BOARDING: {
    noiseGain: 0.22,
    noiseLowpassHz: 320,
    engineGain: 0.015,
    engineLowpassHz: 140,
    engineFreqRatio: 0.72,
  },
  TAXI: {
    noiseGain: 0.3,
    noiseLowpassHz: 380,
    engineGain: 0.045,
    engineLowpassHz: 190,
    engineFreqRatio: 0.84,
  },
  TAKEOFF_CLIMB: {
    noiseGain: 0.62,
    noiseLowpassHz: 760,
    engineGain: 0.14,
    engineLowpassHz: 340,
    engineFreqRatio: 1.18,
  },
  CRUISE: {
    noiseGain: 0.48,
    noiseLowpassHz: 540,
    engineGain: 0.085,
    engineLowpassHz: 240,
    engineFreqRatio: 1.0,
  },
  DESCENT: {
    noiseGain: 0.42,
    noiseLowpassHz: 460,
    engineGain: 0.055,
    engineLowpassHz: 200,
    engineFreqRatio: 0.88,
  },
  LANDING: {
    noiseGain: 0.56,
    noiseLowpassHz: 640,
    engineGain: 0.11,
    engineLowpassHz: 290,
    engineFreqRatio: 1.04,
  },
  ARRIVED: {
    noiseGain: 0.16,
    noiseLowpassHz: 280,
    engineGain: 0.008,
    engineLowpassHz: 130,
    engineFreqRatio: 0.66,
  },
};

interface EngineAcousticProfile {
  /** Base fundamental frequency (Hz) at CRUISE */
  baseFreqHz: number;
  /** Harmonic multiplier for oscillator B */
  oscBRatio: number;
  /** Sub-harmonic multiplier relative to baseFreqHz */
  subRatio: number;
  /** Airflow highpass cutoff (Hz) */
  noiseHighpassHz: number;
  /** Airflow lowpass multiplier relative to phase target */
  noiseLowpassScale: number;
  /** Airflow gain multiplier relative to phase target */
  noiseGainScale: number;
  /** Engine hum lowpass multiplier relative to phase target */
  engineLowpassScale: number;
  /** Engine hum gain multiplier relative to phase target */
  engineGainScale: number;
  /** Soft rhythmic propeller AM depth (0 for jets) */
  propLfoDepth: number;
  /** Propeller blade-pass LFO base rate (Hz) */
  propLfoFreqHz: number;
  /** Reference cruise speed (kts) for dynamic modulation */
  refSpeedKts: number;
}

const ENGINE_PROFILES: Record<AircraftEngineType, EngineAcousticProfile> = {
  // Warm mid-low twin turbofan hum (~68 Hz & ~102 Hz) + pressurized airflow
  'twin-jet': {
    baseFreqHz: 68,
    oscBRatio: 1.5,
    subRatio: 0.5,
    noiseHighpassHz: 52,
    noiseLowpassScale: 1.0,
    noiseGainScale: 1.0,
    engineLowpassScale: 1.0,
    engineGainScale: 1.0,
    propLfoDepth: 0,
    propLfoFreqHz: 18,
    refSpeedKts: 490,
  },
  // Deeper resonant sub-bass widebody 4-engine hum (~54 Hz, ~81 Hz + subtle harmonic beating)
  'quad-jet': {
    baseFreqHz: 54,
    oscBRatio: 1.508,
    subRatio: 0.5,
    noiseHighpassHz: 42,
    noiseLowpassScale: 0.9,
    noiseGainScale: 1.06,
    engineLowpassScale: 0.88,
    engineGainScale: 1.18,
    propLfoDepth: 0,
    propLfoFreqHz: 18,
    refSpeedKts: 500,
  },
  // Soft rhythmic propeller hum (~92 Hz fundamental + gentle ~18 Hz AM LFO blade-pass pulse)
  turboprop: {
    baseFreqHz: 92,
    oscBRatio: 2.0,
    subRatio: 0.5,
    noiseHighpassHz: 60,
    noiseLowpassScale: 0.82,
    noiseGainScale: 0.88,
    engineLowpassScale: 1.18,
    engineGainScale: 1.12,
    propLfoDepth: 0.16,
    propLfoFreqHz: 18,
    refSpeedKts: 320,
  },
  // Sleek high-altitude laminar wind rush, tighter higher-pitched air-con hiss & subtle turbine whine
  supersonic: {
    baseFreqHz: 112,
    oscBRatio: 2.02,
    subRatio: 0.5,
    noiseHighpassHz: 115,
    noiseLowpassScale: 1.55,
    noiseGainScale: 1.08,
    engineLowpassScale: 1.45,
    engineGainScale: 0.86,
    propLfoDepth: 0,
    propLfoFreqHz: 18,
    refSpeedKts: 1176,
  },
  // Quieter, refined executive-cabin low-pass airflow & subtle aft-engine hum
  bizjet: {
    baseFreqHz: 76,
    oscBRatio: 1.5,
    subRatio: 0.5,
    noiseHighpassHz: 58,
    noiseLowpassScale: 0.78,
    noiseGainScale: 0.7,
    engineLowpassScale: 0.82,
    engineGainScale: 0.66,
    propLfoDepth: 0,
    propLfoFreqHz: 18,
    refSpeedKts: 510,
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
 * aircraft-specific harmonic engine profiles, gentle turboprop blade-pass AM LFO,
 * ground runway-rumble vibration texture, and dual-tone seatbelt chimes.
 */
export class CabinAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private chimeGain: GainNode | null = null;

  private cachedNoiseBuffer: AudioBuffer | null = null;
  private cachedNoiseBufferCtx: AudioContext | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private noiseHighpass: BiquadFilterNode | null = null;
  private noiseLowpass: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;

  private rumbleSource: AudioBufferSourceNode | null = null;
  private rumbleLowpass: BiquadFilterNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rumbleStopTimerId: ReturnType<typeof setTimeout> | null = null;

  private engineOscA: OscillatorNode | null = null;
  private engineOscB: OscillatorNode | null = null;
  private engineOscSub: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private propModGain: GainNode | null = null;
  private propLfo: OscillatorNode | null = null;
  private propLfoGain: GainNode | null = null;
  private engineGain: GainNode | null = null;

  private enabled = true;
  private chimesEnabled = true;
  private volume = 0.5;
  private running = false;
  private wantAmbience = false;
  private disposed = false;
  private startToken = 0;
  private suspendTimerId: ReturnType<typeof setTimeout> | null = null;

  private engineType: AircraftEngineType = 'twin-jet';
  private currentPhase: FlightPhase = 'BOARDING';
  private currentAltitudeFt = 0;
  private currentSpeedKts = 0;
  private lastAppliedKey: string | null = null;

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

      this.ensureNoiseBuffer(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  /**
   * Returns the single pre-baked static 4-second brown/pink noise AudioBuffer,
   * generated strictly ONCE per AudioContext.
   */
  private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.cachedNoiseBuffer && this.cachedNoiseBufferCtx === ctx) {
      return this.cachedNoiseBuffer;
    }
    const buffer = this.createCabinNoiseBuffer(ctx);
    this.cachedNoiseBuffer = buffer;
    this.cachedNoiseBufferCtx = ctx;
    return buffer;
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

  private isGroundRumblePhase(): boolean {
    if (this.currentAltitudeFt >= 1500) return false;
    return (
      this.currentPhase === 'TAXI' ||
      this.currentPhase === 'TAKEOFF_CLIMB' ||
      this.currentPhase === 'LANDING'
    );
  }

  private clearRumbleStopTimer(): void {
    if (this.rumbleStopTimerId !== null) {
      clearTimeout(this.rumbleStopTimerId);
      this.rumbleStopTimerId = null;
    }
  }

  private stopRumbleNow(): void {
    this.clearRumbleStopTimer();
    if (this.rumbleSource) {
      try {
        this.rumbleSource.stop();
      } catch {
        // Already stopped
      }
      try {
        this.rumbleSource.disconnect();
      } catch {
        // Already disconnected
      }
      this.rumbleSource = null;
    }
    if (this.rumbleLowpass) {
      try {
        this.rumbleLowpass.disconnect();
      } catch {
        // Already disconnected
      }
      this.rumbleLowpass = null;
    }
    if (this.rumbleGain) {
      try {
        this.rumbleGain.disconnect();
      } catch {
        // Already disconnected
      }
      this.rumbleGain = null;
    }
  }

  private ensureRumbleGraph(ctx: AudioContext, initialGain: number): void {
    if (!this.masterGain) return;
    this.clearRumbleStopTimer();
    if (this.rumbleSource && this.rumbleGain) return;

    const now = ctx.currentTime;
    const buffer = this.ensureNoiseBuffer(ctx);

    const rumbleSource = ctx.createBufferSource();
    rumbleSource.buffer = buffer;
    rumbleSource.loop = true;
    rumbleSource.playbackRate.setValueAtTime(0.65, now);

    const rumbleLowpass = ctx.createBiquadFilter();
    rumbleLowpass.type = 'lowpass';
    rumbleLowpass.frequency.setValueAtTime(58, now);
    rumbleLowpass.Q.value = 1.4;

    const rumbleGain = ctx.createGain();
    rumbleGain.gain.setValueAtTime(0.0001, now);
    if (initialGain > 0.0001) {
      rumbleGain.gain.setTargetAtTime(initialGain, now, 0.25);
    }

    rumbleSource.connect(rumbleLowpass);
    rumbleLowpass.connect(rumbleGain);
    rumbleGain.connect(this.masterGain);
    rumbleSource.start(now);

    this.rumbleSource = rumbleSource;
    this.rumbleLowpass = rumbleLowpass;
    this.rumbleGain = rumbleGain;
  }

  private scheduleRumbleStop(ctx: AudioContext): void {
    if (!this.rumbleSource) return;
    if (this.rumbleGain) {
      const now = ctx.currentTime;
      this.rumbleGain.gain.cancelScheduledValues(now);
      this.rumbleGain.gain.setTargetAtTime(0.0001, now, 0.08);
    }
    if (this.rumbleStopTimerId !== null) return;
    this.rumbleStopTimerId = setTimeout(() => {
      this.rumbleStopTimerId = null;
      if (!this.isGroundRumblePhase() || !this.running) {
        this.stopRumbleNow();
      }
    }, 320);
  }

  private buildAmbienceGraph(ctx: AudioContext): void {
    if (!this.masterGain) return;

    const buffer = this.ensureNoiseBuffer(ctx);
    const now = ctx.currentTime;
    const profile = ENGINE_PROFILES[this.engineType];
    const target = PHASE_TARGETS[this.currentPhase];
    const initFreq = profile.baseFreqHz * target.engineFreqRatio;

    // 1. Filtered pressurized airflow noise (static cached 4s buffer looped cleanly)
    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = buffer;
    noiseSource.loop = true;

    const noiseHighpass = ctx.createBiquadFilter();
    noiseHighpass.type = 'highpass';
    noiseHighpass.frequency.setValueAtTime(profile.noiseHighpassHz, now);
    noiseHighpass.Q.value = 0.7;

    const noiseLowpass = ctx.createBiquadFilter();
    noiseLowpass.type = 'lowpass';
    noiseLowpass.frequency.setValueAtTime(target.noiseLowpassHz * profile.noiseLowpassScale, now);
    noiseLowpass.Q.value = 0.55;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);

    noiseSource.connect(noiseHighpass);
    noiseHighpass.connect(noiseLowpass);
    noiseLowpass.connect(noiseGain);
    noiseGain.connect(this.masterGain);

    // 2. Aircraft-profiled harmonic engine hum + optional turboprop AM LFO
    const engineOscA = ctx.createOscillator();
    engineOscA.type = 'sine';
    engineOscA.frequency.setValueAtTime(initFreq, now);

    const engineOscB = ctx.createOscillator();
    engineOscB.type = 'triangle';
    engineOscB.frequency.setValueAtTime(initFreq * profile.oscBRatio, now);

    const engineOscSub = ctx.createOscillator();
    engineOscSub.type = 'sine';
    engineOscSub.frequency.setValueAtTime(initFreq * profile.subRatio, now);

    const engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.setValueAtTime(target.engineLowpassHz * profile.engineLowpassScale, now);
    engineFilter.Q.value = 0.9;

    const propModGain = ctx.createGain();
    propModGain.gain.setValueAtTime(1.0, now);

    const propLfo = ctx.createOscillator();
    propLfo.type = 'sine';
    propLfo.frequency.setValueAtTime(profile.propLfoFreqHz, now);

    const propLfoGain = ctx.createGain();
    propLfoGain.gain.setValueAtTime(profile.propLfoDepth, now);

    const engineGain = ctx.createGain();
    engineGain.gain.setValueAtTime(0.0001, now);

    engineOscA.connect(engineFilter);
    engineOscB.connect(engineFilter);
    engineOscSub.connect(engineFilter);
    engineFilter.connect(propModGain);
    propLfo.connect(propLfoGain);
    propLfoGain.connect(propModGain.gain);
    propModGain.connect(engineGain);
    engineGain.connect(this.masterGain);

    noiseSource.start(now);
    engineOscA.start(now);
    engineOscB.start(now);
    engineOscSub.start(now);
    propLfo.start(now);

    this.noiseSource = noiseSource;
    this.noiseHighpass = noiseHighpass;
    this.noiseLowpass = noiseLowpass;
    this.noiseGain = noiseGain;

    this.engineOscA = engineOscA;
    this.engineOscB = engineOscB;
    this.engineOscSub = engineOscSub;
    this.engineFilter = engineFilter;
    this.propModGain = propModGain;
    this.propLfo = propLfo;
    this.propLfoGain = propLfoGain;
    this.engineGain = engineGain;
    this.running = true;
    this.lastAppliedKey = null;

    // 3. Spin up runway-rumble source strictly during ground phases (< 1,500 ft)
    if (this.isGroundRumblePhase()) {
      this.ensureRumbleGraph(ctx, this.computeRunwayRumbleGain());
    }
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

    this.stopRumbleNow();

    stopAndDisconnect(this.noiseSource);
    disconnect(this.noiseHighpass);
    disconnect(this.noiseLowpass);
    disconnect(this.noiseGain);

    stopAndDisconnect(this.engineOscA);
    stopAndDisconnect(this.engineOscB);
    stopAndDisconnect(this.engineOscSub);
    stopAndDisconnect(this.propLfo);
    disconnect(this.engineFilter);
    disconnect(this.propModGain);
    disconnect(this.propLfoGain);
    disconnect(this.engineGain);

    this.noiseSource = null;
    this.noiseHighpass = null;
    this.noiseLowpass = null;
    this.noiseGain = null;

    this.engineOscA = null;
    this.engineOscB = null;
    this.engineOscSub = null;
    this.engineFilter = null;
    this.propModGain = null;
    this.propLfo = null;
    this.propLfoGain = null;
    this.engineGain = null;
    this.running = false;
    this.lastAppliedKey = null;
  }

  private clearSuspendTimer(): void {
    if (this.suspendTimerId !== null) {
      clearTimeout(this.suspendTimerId);
      this.suspendTimerId = null;
    }
  }

  private scheduleSuspend(): void {
    if (!this.ctx || this.ctx.state !== 'running' || this.suspendTimerId !== null) {
      return;
    }
    this.suspendTimerId = setTimeout(() => {
      this.suspendTimerId = null;
      if (this.disposed || !this.ctx || this.ctx.state !== 'running') return;
      if (!this.running || !this.enabled || this.volume <= 0) {
        void this.ctx.suspend().catch(() => {
          // Ignore suspend errors
        });
      }
    }, SUSPEND_AFTER_FADE_MS);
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

  private syncPowerState(): void {
    if (this.disposed) return;
    const shouldBeAudible = this.enabled && this.volume > 0;

    if (!shouldBeAudible) {
      this.applyGainTargets();
      this.scheduleSuspend();
      return;
    }

    this.clearSuspendTimer();
    if (this.wantAmbience && !this.running) {
      void this.start();
      return;
    }

    if (this.ctx && this.ctx.state === 'suspended' && this.running) {
      void this.ctx
        .resume()
        .then(() => {
          if (!this.disposed && this.enabled && this.volume > 0) {
            this.applyGainTargets();
            this.applyPhaseTargets();
          }
        })
        .catch(() => {
          // Autoplay policy blocked resume until a user gesture occurs.
        });
      return;
    }

    this.applyGainTargets();
  }

  private computeRunwayRumbleGain(): number {
    // Active strictly on ground roll / taxi / landing rollout; fades to zero above 1,500 ft.
    if (this.currentAltitudeFt >= 1500) return 0;

    const altFade = clamp01(1 - this.currentAltitudeFt / 1500);
    const speedFactor = 0.55 + 0.45 * clamp01(this.currentSpeedKts / 150);

    switch (this.currentPhase) {
      case 'TAXI':
        return 0.14 * altFade * speedFactor;
      case 'TAKEOFF_CLIMB':
        return 0.34 * altFade * speedFactor;
      case 'LANDING':
        return 0.28 * altFade * speedFactor;
      default:
        return 0;
    }
  }

  private applyPhaseTargets(force = false): void {
    if (!this.ctx || !this.running) return;
    const isGroundRumble = this.isGroundRumblePhase();
    const signature = `${this.engineType}|${this.currentPhase}|${isGroundRumble ? 1 : 0}`;
    if (!force && this.lastAppliedKey === signature) {
      return;
    }
    this.lastAppliedKey = signature;

    const now = this.ctx.currentTime;
    const base = PHASE_TARGETS[this.currentPhase];
    const profile = ENGINE_PROFILES[this.engineType];

    const altRatio = clamp01(this.currentAltitudeFt / 42000);
    const speedRatio = clamp01(this.currentSpeedKts / profile.refSpeedKts);

    const targetNoiseGain =
      base.noiseGain * profile.noiseGainScale * (0.86 + speedRatio * 0.24);
    const targetNoiseLowpass =
      (base.noiseLowpassHz + speedRatio * 140 - altRatio * 55) * profile.noiseLowpassScale;
    const targetEngineGain =
      base.engineGain * profile.engineGainScale * (0.88 + speedRatio * 0.22);
    const targetEngineLowpass =
      (base.engineLowpassHz + speedRatio * 60) * profile.engineLowpassScale;
    const targetEngineFreq =
      profile.baseFreqHz * (base.engineFreqRatio + speedRatio * 0.12);
    const targetPropLfoFreq = Math.max(
      16,
      Math.min(22, profile.propLfoFreqHz - 1.5 + speedRatio * 4.5),
    );
    const targetRumbleGain = this.computeRunwayRumbleGain();

    if (this.noiseGain) {
      this.noiseGain.gain.setTargetAtTime(targetNoiseGain, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.noiseHighpass) {
      this.noiseHighpass.frequency.setTargetAtTime(
        profile.noiseHighpassHz,
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.noiseLowpass) {
      this.noiseLowpass.frequency.setTargetAtTime(
        Math.max(180, Math.min(1650, targetNoiseLowpass)),
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }

    // Keep runway-rumble source stopped & disconnected when airborne above 1,500 ft / CRUISE
    if (isGroundRumble && targetRumbleGain > 0.0005) {
      this.ensureRumbleGraph(this.ctx, targetRumbleGain);
      if (this.rumbleGain) {
        this.rumbleGain.gain.setTargetAtTime(targetRumbleGain, now, 0.28);
      }
    } else if (this.rumbleSource) {
      this.scheduleRumbleStop(this.ctx);
    }

    if (this.engineGain) {
      this.engineGain.gain.setTargetAtTime(targetEngineGain, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.engineFilter) {
      this.engineFilter.frequency.setTargetAtTime(
        Math.max(95, Math.min(680, targetEngineLowpass)),
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.engineOscA) {
      this.engineOscA.frequency.setTargetAtTime(targetEngineFreq, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.engineOscB) {
      this.engineOscB.frequency.setTargetAtTime(
        targetEngineFreq * profile.oscBRatio,
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.engineOscSub) {
      this.engineOscSub.frequency.setTargetAtTime(
        targetEngineFreq * profile.subRatio,
        now,
        PARAM_TIME_CONSTANT_SEC,
      );
    }
    if (this.propLfo) {
      this.propLfo.frequency.setTargetAtTime(targetPropLfoFreq, now, PARAM_TIME_CONSTANT_SEC);
    }
    if (this.propLfoGain) {
      this.propLfoGain.gain.setTargetAtTime(profile.propLfoDepth, now, PARAM_TIME_CONSTANT_SEC);
    }
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.wantAmbience = true;

    if (!this.enabled || this.volume <= 0) {
      this.applyGainTargets();
      this.scheduleSuspend();
      return;
    }

    this.clearSuspendTimer();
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
    if (!this.enabled || this.volume <= 0) {
      this.applyGainTargets();
      this.scheduleSuspend();
      return;
    }

    if (!this.running) {
      this.buildAmbienceGraph(ctx);
    }

    this.applyGainTargets();
    this.applyPhaseTargets(true);
  }

  stop(): void {
    this.wantAmbience = false;
    this.startToken++;
    this.clearSuspendTimer();
    this.teardownAmbienceGraph();
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend().catch(() => {
        // Ignore suspend errors
      });
    }
  }

  setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.enabled === next) return;
    this.enabled = next;
    this.syncPowerState();
  }

  setVolume(volume: number): void {
    const next = clamp01(volume);
    if (this.volume === next) return;
    this.volume = next;
    this.syncPowerState();
  }

  setChimesEnabled(enabled: boolean): void {
    this.chimesEnabled = Boolean(enabled);
    this.applyGainTargets();
  }

  setAircraftProfile(engineType: AircraftEngineType): void {
    const next: AircraftEngineType = ENGINE_PROFILES[engineType] ? engineType : 'twin-jet';
    if (this.engineType === next && this.running) return;
    this.engineType = next;
    this.lastAppliedKey = null;
    this.applyPhaseTargets(true);
  }

  updatePhase(phase: FlightPhase, altitudeFt: number, speedKts: number): void {
    const nextAlt = Number.isFinite(altitudeFt) ? Math.max(0, altitudeFt) : 0;
    const nextSpd = Number.isFinite(speedKts) ? Math.max(0, speedKts) : 0;
    const prevRumble = this.isGroundRumblePhase();
    const phaseChanged = this.currentPhase !== phase;

    this.currentPhase = phase;
    this.currentAltitudeFt = nextAlt;
    this.currentSpeedKts = nextSpd;

    const nextRumble = this.isGroundRumblePhase();
    if (!phaseChanged && prevRumble === nextRumble) {
      return;
    }
    this.applyPhaseTargets(true);
  }

  playSeatbeltChime(double = false): void {
    if (this.disposed || !this.enabled || !this.chimesEnabled || this.volume <= 0) return;
    this.clearSuspendTimer();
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
    this.wantAmbience = false;
    this.startToken++;
    this.clearSuspendTimer();
    this.teardownAmbienceGraph();

    try {
      this.masterGain?.disconnect();
      this.chimeGain?.disconnect();
    } catch {
      // Ignore
    }
    this.masterGain = null;
    this.chimeGain = null;
    this.cachedNoiseBuffer = null;
    this.cachedNoiseBufferCtx = null;

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {
        // Ignore close errors
      });
    }
  }
}
