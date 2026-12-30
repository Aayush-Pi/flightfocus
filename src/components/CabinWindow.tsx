import { useEffect, useRef, useState } from 'preact/hooks';
import type {
  Aircraft,
  CabinWindowProps,
  FlightPhase,
  FlightTelemetry,
  TimeOfDayMode,
} from '../types';
import './CabinWindow.css';

const FRAME_INTERVAL_MS = 1000 / 30; // Strict <= 30 FPS cap

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): string {
  const r = Math.round(lerp(a[0], b[0], t));
  const g = Math.round(lerp(a[1], b[1], t));
  const bl = Math.round(lerp(a[2], b[2], t));
  return `rgb(${r},${g},${bl})`;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

function formatRemaining(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatPhase(phase: FlightPhase): string {
  switch (phase) {
    case 'BOARDING':
      return 'BOARDING';
    case 'TAXI':
      return 'TAXI';
    case 'TAKEOFF_CLIMB':
      return 'CLIMB';
    case 'CRUISE':
      return 'CRUISE';
    case 'DESCENT':
      return 'DESCENT';
    case 'LANDING':
      return 'LANDING';
    case 'ARRIVED':
      return 'ARRIVED';
  }
}

/* Pre-generated deterministic scene entities (zero GC churn per frame) */
function seeded(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface StarDef {
  x: number;
  y: number;
  r: number;
  baseAlpha: number;
  phase: number;
  speed: number;
}

interface CloudPuff {
  x: number; // 0..1 normalized wrapping lane
  y: number; // 0..1 depth offset inside cloud band
  w: number; // relative width
  h: number; // relative height
  layer: 0 | 1 | 2; // 0 = far, 1 = mid, 2 = near
  shade: number;
}

interface CityLight {
  x: number; // 0..1 wrapping
  depth: number; // 0 (horizon) .. 1 (near)
  size: number;
  warm: boolean;
  alpha: number;
}

const STARS: StarDef[] = (() => {
  const rnd = seeded(4207);
  const out: StarDef[] = [];
  for (let i = 0; i < 64; i++) {
    out.push({
      x: rnd(),
      y: rnd() * 0.62,
      r: rnd() > 0.85 ? 1.5 : rnd() > 0.45 ? 1.0 : 0.75,
      baseAlpha: 0.25 + rnd() * 0.65,
      phase: rnd() * Math.PI * 2,
      speed: 0.8 + rnd() * 1.9,
    });
  }
  return out;
})();

const CLOUDS: CloudPuff[] = (() => {
  const rnd = seeded(1911);
  const out: CloudPuff[] = [];
  for (let layer = 0 as 0 | 1 | 2; layer <= 2; layer = (layer + 1) as 0 | 1 | 2) {
    const count = layer === 0 ? 11 : layer === 1 ? 10 : 8;
    for (let i = 0; i < count; i++) {
      out.push({
        x: (i / count) + (rnd() - 0.5) * (0.65 / count),
        y: layer === 0 ? rnd() * 0.22 : layer === 1 ? 0.16 + rnd() * 0.34 : 0.44 + rnd() * 0.45,
        w: layer === 0 ? 0.18 + rnd() * 0.14 : layer === 1 ? 0.22 + rnd() * 0.18 : 0.28 + rnd() * 0.22,
        h: layer === 0 ? 0.045 + rnd() * 0.03 : layer === 1 ? 0.065 + rnd() * 0.045 : 0.095 + rnd() * 0.055,
        layer,
        shade: 0.86 + rnd() * 0.14,
      });
    }
  }
  return out;
})();

const CITY_LIGHTS: CityLight[] = (() => {
  const rnd = seeded(8831);
  const out: CityLight[] = [];
  for (let i = 0; i < 86; i++) {
    out.push({
      x: rnd(),
      depth: Math.pow(rnd(), 0.72),
      size: 0.8 + rnd() * 1.6,
      warm: rnd() > 0.28,
      alpha: 0.35 + rnd() * 0.65,
    });
  }
  return out;
})();

/* Natural aviation sky palettes — muted, realistic, zero neon/rainbow */
interface SkyPalette {
  zenith: [number, number, number];
  mid: [number, number, number];
  horizon: [number, number, number];
  ground: [number, number, number];
  cloudTop: [number, number, number];
  cloudBase: [number, number, number];
  sunAlpha: number;
  sunColor: [number, number, number];
  sunY: number; // relative to horizon (0 = at horizon, negative = above)
  moonAlpha: number;
  starAlpha: number;
  cityAlpha: number;
  wingLight: [number, number, number];
  wingMid: [number, number, number];
  wingDark: [number, number, number];
  edgeTint: [number, number, number];
}

const SKY_PRESETS: Record<Exclude<TimeOfDayMode, 'auto'>, SkyPalette> = {
  dawn: {
    zenith: [22, 34, 58],
    mid: [58, 76, 108],
    horizon: [198, 146, 114],
    ground: [22, 24, 30],
    cloudTop: [192, 160, 142],
    cloudBase: [56, 62, 78],
    sunAlpha: 0.82,
    sunColor: [244, 194, 134],
    sunY: -0.04,
    moonAlpha: 0.0,
    starAlpha: 0.22,
    cityAlpha: 0.62,
    wingLight: [164, 152, 146],
    wingMid: [96, 98, 108],
    wingDark: [44, 48, 58],
    edgeTint: [232, 184, 142],
  },
  day: {
    zenith: [38, 66, 108],
    mid: [82, 120, 164],
    horizon: [168, 188, 206],
    ground: [42, 49, 58],
    cloudTop: [218, 224, 232],
    cloudBase: [118, 130, 148],
    sunAlpha: 0.68,
    sunColor: [248, 242, 224],
    sunY: -0.34,
    moonAlpha: 0.0,
    starAlpha: 0.0,
    cityAlpha: 0.0,
    wingLight: [204, 210, 218],
    wingMid: [134, 142, 154],
    wingDark: [64, 72, 84],
    edgeTint: [236, 240, 246],
  },
  golden: {
    zenith: [28, 42, 72],
    mid: [86, 88, 110],
    horizon: [212, 148, 92],
    ground: [24, 23, 28],
    cloudTop: [214, 168, 128],
    cloudBase: [68, 64, 78],
    sunAlpha: 0.9,
    sunColor: [245, 197, 66],
    sunY: -0.06,
    moonAlpha: 0.0,
    starAlpha: 0.14,
    cityAlpha: 0.54,
    wingLight: [188, 164, 138],
    wingMid: [108, 100, 102],
    wingDark: [48, 46, 54],
    edgeTint: [242, 196, 122],
  },
  night: {
    zenith: [7, 10, 16],
    mid: [14, 20, 32],
    horizon: [26, 34, 48],
    ground: [9, 11, 14],
    cloudTop: [34, 42, 56],
    cloudBase: [12, 15, 22],
    sunAlpha: 0.0,
    sunColor: [245, 197, 66],
    sunY: 0.2,
    moonAlpha: 0.85,
    starAlpha: 0.92,
    cityAlpha: 0.95,
    wingLight: [72, 80, 94],
    wingMid: [38, 43, 52],
    wingDark: [18, 21, 26],
    edgeTint: [102, 114, 134],
  },
};

function blendPalettes(a: SkyPalette, b: SkyPalette, t: number): SkyPalette {
  return {
    zenith: lerpRgb(a.zenith, b.zenith, t),
    mid: lerpRgb(a.mid, b.mid, t),
    horizon: lerpRgb(a.horizon, b.horizon, t),
    ground: lerpRgb(a.ground, b.ground, t),
    cloudTop: lerpRgb(a.cloudTop, b.cloudTop, t),
    cloudBase: lerpRgb(a.cloudBase, b.cloudBase, t),
    sunAlpha: lerp(a.sunAlpha, b.sunAlpha, t),
    sunColor: lerpRgb(a.sunColor, b.sunColor, t),
    sunY: lerp(a.sunY, b.sunY, t),
    moonAlpha: lerp(a.moonAlpha, b.moonAlpha, t),
    starAlpha: lerp(a.starAlpha, b.starAlpha, t),
    cityAlpha: lerp(a.cityAlpha, b.cityAlpha, t),
    wingLight: lerpRgb(a.wingLight, b.wingLight, t),
    wingMid: lerpRgb(a.wingMid, b.wingMid, t),
    wingDark: lerpRgb(a.wingDark, b.wingDark, t),
    edgeTint: lerpRgb(a.edgeTint, b.edgeTint, t),
  };
}

/** Resolve atmospheric sky palette from TimeOfDayMode and local solar longitude */
function resolveSkyPalette(mode: TimeOfDayMode, lon: number, altitudeFt: number, isSupersonic?: boolean): SkyPalette {
  let base: SkyPalette;
  if (mode !== 'auto') {
    base = SKY_PRESETS[mode];
  } else {
    const now = new Date();
    const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60;
    const localHour = ((utcHours + lon / 15) % 24 + 24) % 24;

    if (localHour >= 5 && localHour < 7) {
      base = blendPalettes(SKY_PRESETS.night, SKY_PRESETS.dawn, (localHour - 5) / 2);
    } else if (localHour >= 7 && localHour < 9) {
      base = blendPalettes(SKY_PRESETS.dawn, SKY_PRESETS.day, (localHour - 7) / 2);
    } else if (localHour >= 9 && localHour < 16.5) {
      base = SKY_PRESETS.day;
    } else if (localHour >= 16.5 && localHour < 18.5) {
      base = blendPalettes(SKY_PRESETS.day, SKY_PRESETS.golden, (localHour - 16.5) / 2);
    } else if (localHour >= 18.5 && localHour < 20.5) {
      base = blendPalettes(SKY_PRESETS.golden, SKY_PRESETS.night, (localHour - 18.5) / 2);
    } else {
      base = SKY_PRESETS.night;
    }
  }

  // Subtle high-altitude stratosphere darkening (stronger for Concorde at FL550+)
  const altRatio = clamp(altitudeFt / (isSupersonic ? 60000 : 42000), 0, 1);
  if (altRatio < 0.25) return base;
  const darkAmt = (altRatio - 0.25) * (isSupersonic ? 0.55 : 0.26);
  return {
    ...base,
    zenith: lerpRgb(base.zenith, [6, 9, 16], darkAmt),
    mid: lerpRgb(base.mid, [18, 28, 48], darkAmt * 0.55),
    starAlpha: clamp(base.starAlpha + (isSupersonic ? altRatio * 0.45 : altRatio * 0.14), 0, 1),
  };
}

/** Render realistic under-wing engine nacelle */
function drawEngineNacelle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sky: SkyPalette
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Pylon strut joining wing underside to nacelle
  ctx.beginPath();
  ctx.moveTo(-4, -18);
  ctx.lineTo(14, -16);
  ctx.lineTo(18, -2);
  ctx.lineTo(-2, -2);
  ctx.closePath();
  ctx.fillStyle = lerpColor(sky.wingDark, [14, 16, 20], 0.35);
  ctx.fill();

  // Main cylindrical nacelle cowling
  ctx.beginPath();
  ctx.moveTo(-26, -4);
  ctx.quadraticCurveTo(0, -8, 24, -4);
  ctx.lineTo(31, 4);
  ctx.lineTo(25, 16);
  ctx.quadraticCurveTo(0, 20, -24, 15);
  ctx.quadraticCurveTo(-30, 6, -26, -4);
  ctx.closePath();

  const cowlingGrad = ctx.createLinearGradient(0, -7, 0, 18);
  cowlingGrad.addColorStop(0, lerpColor(sky.wingLight, [255, 255, 255], 0.08));
  cowlingGrad.addColorStop(0.5, lerpColor(sky.wingMid, sky.wingDark, 0.2));
  cowlingGrad.addColorStop(1, lerpColor(sky.wingDark, [8, 10, 14], 0.45));
  ctx.fillStyle = cowlingGrad;
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.3);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Exhaust cone
  ctx.beginPath();
  ctx.moveTo(26, -1);
  ctx.lineTo(39, 3);
  ctx.lineTo(36, 12);
  ctx.lineTo(25, 13);
  ctx.closePath();
  ctx.fillStyle = lerpColor(sky.wingDark, [28, 30, 36], 0.5);
  ctx.fill();

  // Subtle front intake metallic lip
  ctx.beginPath();
  ctx.ellipse(-25, 5.5, 4.2, 9.6, 0, 0, Math.PI * 2);
  ctx.fillStyle = lerpColor([16, 18, 24], sky.wingDark, 0.25);
  ctx.fill();
  ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.4);
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.restore();
}

/** Draw aircraft wing silhouette matching WingletStyle + EngineCount */
function drawWing(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  aircraft: Aircraft,
  sky: SkyPalette,
  vibY: number,
  timeSec: number
): void {
  const style = aircraft.wingletStyle;
  ctx.save();
  ctx.translate(0, vibY);

  // Subtle leading-to-trailing wing surface gradient
  const wingGrad = ctx.createLinearGradient(0, h * 0.48, w * 0.72, h * 0.92);
  wingGrad.addColorStop(0, lerpColor(sky.wingLight, sky.edgeTint, 0.25));
  wingGrad.addColorStop(0.55, lerpColor(sky.wingMid, sky.wingLight, 0.22));
  wingGrad.addColorStop(1, lerpColor(sky.wingDark, sky.wingMid, 0.35));

  // Window-seat perspective: root near bottom-left edge extending out-and-up toward mid-right
  const tipX = style === 'delta' ? w * 0.86 : style === 'raked' ? w * 0.84 : w * 0.78;
  const tipY = style === 'delta' ? h * 0.62 : style === 'straight' ? h * 0.59 : h * 0.56;

  // Under-wing engine nacelle(s) drawn behind/under the wing edge
  if (style !== 'delta') {
    if (aircraft.engineCount === 4) {
      drawEngineNacelle(ctx, w * 0.31, h * 0.74, Math.min(w, h) / 340, sky);
      drawEngineNacelle(ctx, w * 0.52, h * 0.665, Math.min(w, h) / 480, sky);
    } else {
      drawEngineNacelle(ctx, w * 0.35, h * 0.725, Math.min(w, h) / 320, sky);
    }
  }

  // Main wing body polygon
  ctx.beginPath();
  if (style === 'delta') {
    // Concorde sweeping ogival delta wing
    ctx.moveTo(-w * 0.05, h * 1.05);
    ctx.lineTo(-w * 0.05, h * 0.68);
    ctx.bezierCurveTo(w * 0.24, h * 0.63, w * 0.54, h * 0.59, tipX, tipY);
    ctx.lineTo(tipX + w * 0.025, tipY + h * 0.04);
    ctx.quadraticCurveTo(w * 0.55, h * 0.82, w * 0.22, h * 1.08);
    ctx.closePath();
  } else if (style === 'raked') {
    ctx.moveTo(-w * 0.05, h * 1.04);
    ctx.lineTo(-w * 0.05, h * 0.64);
    ctx.lineTo(w * 0.68, h * 0.585);
    ctx.lineTo(tipX, tipY - h * 0.015);
    ctx.lineTo(tipX + w * 0.022, tipY + h * 0.008);
    ctx.lineTo(w * 0.71, h * 0.625);
    ctx.lineTo(w * 0.2, h * 1.06);
    ctx.closePath();
  } else {
    ctx.moveTo(-w * 0.05, h * 1.05);
    ctx.lineTo(-w * 0.05, h * 0.63);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.028);
    ctx.lineTo(w * 0.22, h * 1.06);
    ctx.closePath();
  }

  ctx.fillStyle = wingGrad;
  ctx.fill();

  // Leading-edge specular highlight strip
  ctx.beginPath();
  if (style === 'delta') {
    ctx.moveTo(-w * 0.04, h * 0.68);
    ctx.bezierCurveTo(w * 0.24, h * 0.63, w * 0.54, h * 0.59, tipX, tipY);
  } else if (style === 'raked') {
    ctx.moveTo(-w * 0.04, h * 0.64);
    ctx.lineTo(w * 0.68, h * 0.585);
    ctx.lineTo(tipX, tipY - h * 0.015);
  } else {
    ctx.moveTo(-w * 0.04, h * 0.63);
    ctx.lineTo(tipX, tipY);
  }
  ctx.strokeStyle = lerpColor(sky.edgeTint, [255, 255, 255], 0.16);
  ctx.lineWidth = Math.max(1.2, h * 0.0045);
  ctx.stroke();

  // Subtle wing panel seam lines & flap track fairings
  ctx.strokeStyle = lerpColor(sky.wingDark, [0, 0, 0], 0.22);
  ctx.lineWidth = 0.8;
  ctx.globalAlpha = 0.45;
  if (style === 'delta') {
    for (const frac of [0.22, 0.42, 0.62]) {
      ctx.beginPath();
      ctx.moveTo(w * frac, h * lerp(0.65, 0.60, frac));
      ctx.lineTo(w * (frac + 0.08), h * lerp(0.95, 0.72, frac));
      ctx.stroke();
    }
  } else {
    // Spar line
    ctx.beginPath();
    ctx.moveTo(-w * 0.02, h * 0.73);
    ctx.lineTo(tipX - w * 0.01, tipY + h * 0.016);
    ctx.stroke();

    // Flap track fairings along trailing edge
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.3);
    for (const t of [0.22, 0.4, 0.58, 0.74]) {
      const fx = lerp(w * 0.2, tipX, t);
      const fy = lerp(h * 1.0, tipY + h * 0.032, t);
      const flen = lerp(w * 0.045, w * 0.018, t);
      ctx.beginPath();
      ctx.moveTo(fx, fy - h * 0.012);
      ctx.lineTo(fx + flen, fy + h * 0.018);
      ctx.lineTo(fx + flen * 0.7, fy + h * 0.024);
      ctx.lineTo(fx - flen * 0.15, fy - h * 0.004);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // Distinct winglet geometries
  let navX = tipX + w * 0.01;
  let navY = tipY + h * 0.008;

  if (style === 'sharklet') {
    // Tall smoothly swept A320neo sharklet
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.028, tipY + h * 0.006);
    ctx.quadraticCurveTo(tipX + w * 0.008, tipY - h * 0.018, tipX + w * 0.032, tipY - h * 0.13);
    ctx.lineTo(tipX + w * 0.042, tipY - h * 0.125);
    ctx.quadraticCurveTo(tipX + w * 0.032, tipY - h * 0.01, tipX + w * 0.018, tipY + h * 0.028);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, [245, 197, 66], 0.06);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.5);
    ctx.lineWidth = 0.9;
    ctx.stroke();
    navX = tipX + w * 0.022;
    navY = tipY + h * 0.004;
  } else if (style === 'blended') {
    // Gracefully rounded Boeing 737 blended winglet
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.022, tipY + h * 0.004);
    ctx.quadraticCurveTo(tipX + w * 0.004, tipY - h * 0.01, tipX + w * 0.02, tipY - h * 0.095);
    ctx.lineTo(tipX + w * 0.033, tipY - h * 0.09);
    ctx.quadraticCurveTo(tipX + w * 0.026, tipY - h * 0.008, tipX + w * 0.018, tipY + h * 0.026);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingMid, sky.wingDark, 0.45);
    ctx.fill();
    ctx.strokeStyle = lerpColor(sky.edgeTint, sky.wingLight, 0.45);
    ctx.lineWidth = 0.9;
    ctx.stroke();
    navX = tipX + w * 0.018;
    navY = tipY + h * 0.006;
  } else if (style === 'straight') {
    // Classic clean flat wingtip fairing
    ctx.beginPath();
    ctx.ellipse(tipX + w * 0.01, tipY + h * 0.014, w * 0.01, h * 0.016, -0.35, 0, Math.PI * 2);
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingMid, 0.4);
    ctx.fill();
    navX = tipX + w * 0.016;
    navY = tipY + h * 0.01;
  } else if (style === 'raked') {
    navX = tipX + w * 0.018;
    navY = tipY + h * 0.001;
  } else if (style === 'delta') {
    // Slim Concorde wingtip fence/nav pod
    ctx.beginPath();
    ctx.moveTo(tipX - w * 0.004, tipY);
    ctx.lineTo(tipX + w * 0.026, tipY + h * 0.036);
    ctx.lineTo(tipX + w * 0.018, tipY + h * 0.044);
    ctx.closePath();
    ctx.fillStyle = lerpColor(sky.wingDark, sky.wingDark, 0);
    ctx.fill();
    navX = tipX + w * 0.008;
    navY = tipY + h * 0.006;
  }

  // Subtle port navigation light (dim aviation red) + periodic crisp white strobe flash
  const nightBoost = clamp(sky.starAlpha * 0.7 + 0.3, 0.3, 1);
  ctx.beginPath();
  ctx.arc(navX, navY, 1.8, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(217, 83, 79, ${(0.7 * nightBoost).toFixed(2)})`;
  ctx.fill();

  const strobeCycle = timeSec % 2.4;
  if (strobeCycle < 0.08 || (strobeCycle > 0.16 && strobeCycle < 0.22)) {
    ctx.beginPath();
    ctx.arc(navX + 1.5, navY, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(234, 236, 239, ${(0.75 * nightBoost).toFixed(2)})`;
    ctx.fill();
  }

  ctx.restore();
}

export function CabinWindow({
  aircraft,
  origin,
  destination,
  telemetry,
  viewMode,
  timeOfDay,
  shadeLevel,
  onShadeChange,
  paused = false,
  compact = false,
  className = '',
}: CabinWindowProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const rafRef = useRef<number | null>(null);
  const lastDrawRef = useRef<number>(0);
  const animTimeRef = useRef<number>(0);
  const lastTickRef = useRef<number>(0);
  const dragShadeRef = useRef<{ active: boolean; pointerId: number }>({
    active: false,
    pointerId: -1,
  });

  const [draggingShade, setDraggingShade] = useState(false);

  const clampedShade = clamp(shadeLevel, 0, 1);
  const isFullyShaded = clampedShade >= 0.995;
  const propsRef = useRef({
    aircraft,
    origin,
    destination,
    telemetry,
    viewMode,
    timeOfDay,
    shade: clampedShade,
    paused,
    compact,
  });
  propsRef.current = {
    aircraft,
    origin,
    destination,
    telemetry,
    viewMode,
    timeOfDay,
    shade: clampedShade,
    paused,
    compact,
  };

  function drawScene(simTimeSec: number): void {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h } = sizeRef.current;
    if (w <= 0 || h <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.round(w * dpr);
    const th = Math.round(h * dpr);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const p = propsRef.current;
    const tel: FlightTelemetry = p.telemetry;
    const sky = resolveSkyPalette(
      p.timeOfDay,
      tel.position.lon,
      tel.altitudeFt,
      p.aircraft.isSupersonic
    );

    const cruiseAlt = Math.max(10000, p.aircraft.cruiseAltitudeFt);
    const altFrac = clamp(tel.altitudeFt / cruiseAlt, 0, 1);

    // Horizon position shifts subtly with pitch during takeoff/climb/descent/landing
    let horizonFrac = 0.56;
    if (tel.phase === 'TAKEOFF_CLIMB') {
      horizonFrac = lerp(0.62, 0.54, tel.phaseProgress);
    } else if (tel.phase === 'CRUISE') {
      horizonFrac = 0.53;
    } else if (tel.phase === 'DESCENT') {
      horizonFrac = lerp(0.53, 0.60, tel.phaseProgress);
    } else if (tel.phase === 'LANDING') {
      horizonFrac = lerp(0.60, 0.57, tel.phaseProgress);
    } else if (tel.phase === 'BOARDING' || tel.phase === 'TAXI' || tel.phase === 'ARRIVED') {
      horizonFrac = 0.59;
    }
    const horizonY = h * horizonFrac;

    // 1. Atmospheric sky gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY + h * 0.04);
    skyGrad.addColorStop(0, lerpColor(sky.zenith, sky.zenith, 0));
    skyGrad.addColorStop(0.58, lerpColor(sky.mid, sky.mid, 0));
    skyGrad.addColorStop(1, lerpColor(sky.horizon, sky.horizon, 0));
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. Twinkling stars at night / twilight / high altitude
    if (sky.starAlpha > 0.02) {
      for (let i = 0; i < STARS.length; i++) {
        const s = STARS[i];
        const sx = s.x * w;
        const sy = s.y * horizonY * 1.15;
        const twinkle = 0.72 + 0.28 * Math.sin(simTimeSec * s.speed + s.phase);
        const alpha = s.baseAlpha * sky.starAlpha * twinkle * (1 - clamp((sy / horizonY) * 0.65, 0, 0.85));
        if (alpha < 0.03) continue;
        ctx.fillStyle = `rgba(234, 236, 239, ${alpha.toFixed(2)})`;
        ctx.fillRect(sx, sy, s.r, s.r);
      }
    }

    // 3. Subtle realistic sun or moon disk
    if (sky.sunAlpha > 0.04) {
      const sunX = w * 0.62;
      const sunY = horizonY + h * sky.sunY;
      const haloR = Math.min(w, h) * 0.34;
      const halo = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, haloR);
      halo.addColorStop(
        0,
        `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${(sky.sunAlpha * 0.65).toFixed(2)})`
      );
      halo.addColorStop(
        0.2,
        `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${(sky.sunAlpha * 0.22).toFixed(2)})`
      );
      halo.addColorStop(1, 'rgba(245, 197, 66, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(sunX, sunY, haloR, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(sunX, sunY, Math.max(6, Math.min(w, h) * 0.028), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${Math.round(sky.sunColor[0])},${Math.round(sky.sunColor[1])},${Math.round(sky.sunColor[2])},${sky.sunAlpha.toFixed(2)})`;
      ctx.fill();
    }

    if (sky.moonAlpha > 0.04) {
      const moonX = w * 0.7;
      const moonY = h * 0.22;
      const mr = Math.max(6, Math.min(w, h) * 0.026);
      ctx.save();
      ctx.beginPath();
      ctx.arc(moonX, moonY, mr, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(216, 222, 232, ${sky.moonAlpha.toFixed(2)})`;
      ctx.fill();
      // Subtle crescent cutout matching night zenith
      ctx.beginPath();
      ctx.arc(moonX - mr * 0.36, moonY - mr * 0.14, mr * 0.88, 0, Math.PI * 2);
      ctx.fillStyle = lerpColor(sky.zenith, sky.mid, 0.25);
      ctx.fill();
      ctx.restore();
    }

    // 4. Lower ground / earth curvature plane
    const curvatureDrop = altFrac * h * 0.025;
    const groundGrad = ctx.createLinearGradient(0, horizonY - curvatureDrop, 0, h);
    groundGrad.addColorStop(0, lerpColor(sky.horizon, sky.ground, 0.55));
    groundGrad.addColorStop(0.28, lerpColor(sky.ground, sky.cloudBase, 0.18));
    groundGrad.addColorStop(1, lerpColor(sky.ground, [8, 10, 14], 0.35));

    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, horizonY + curvatureDrop);
    ctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Subtle horizon atmospheric limb hairline
    ctx.beginPath();
    ctx.moveTo(0, horizonY + curvatureDrop);
    ctx.quadraticCurveTo(w * 0.5, horizonY - curvatureDrop, w, horizonY + curvatureDrop);
    ctx.strokeStyle = lerpColor(sky.horizon, sky.edgeTint, 0.35);
    ctx.globalAlpha = 0.32;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 5. Ground lights & runway/apron cues during taxi, climb, descent, landing, and night cruise
    const groundScroll =
      tel.phase === 'TAXI'
        ? simTimeSec * 0.04
        : tel.phase === 'TAKEOFF_CLIMB'
          ? simTimeSec * 0.14
          : tel.phase === 'DESCENT' || tel.phase === 'LANDING'
            ? simTimeSec * 0.12
            : tel.phase === 'CRUISE'
              ? simTimeSec * 0.015
              : 0;

    if (sky.cityAlpha > 0.05) {
      const visibilityFactor =
        tel.phase === 'CRUISE' ? 0.25 : tel.phase === 'BOARDING' || tel.phase === 'ARRIVED' ? 0.55 : 0.95;
      const baseAlpha = sky.cityAlpha * visibilityFactor;
      for (let i = 0; i < CITY_LIGHTS.length; i++) {
        const cl = CITY_LIGHTS[i];
        const depth = cl.depth;
        const speedMult = 0.25 + depth * 1.1;
        const lx = (((cl.x - groundScroll * speedMult) % 1) + 1) % 1 * w;
        const ly = horizonY + depth * (h - horizonY) * 0.94;
        const dotSize = cl.size * (0.55 + depth * 0.95) * (1 - altFrac * 0.45);
        const alpha = cl.alpha * baseAlpha * (0.25 + depth * 0.75);
        ctx.fillStyle = cl.warm
          ? `rgba(240, 198, 108, ${alpha.toFixed(2)})`
          : `rgba(220, 226, 236, ${(alpha * 0.8).toFixed(2)})`;
        ctx.fillRect(lx, ly, dotSize, dotSize);
      }
    }

    // Subtle receding runway edge lights during ground/takeoff/landing
    if (
      tel.phase === 'TAXI' ||
      tel.phase === 'TAKEOFF_CLIMB' ||
      tel.phase === 'LANDING' ||
      tel.phase === 'BOARDING' ||
      tel.phase === 'ARRIVED'
    ) {
      const runwayFade =
        tel.phase === 'TAKEOFF_CLIMB'
          ? 1 - clamp(tel.phaseProgress * 1.6, 0, 1)
          : tel.phase === 'LANDING'
            ? clamp(tel.phaseProgress * 1.4, 0.2, 1)
            : 0.7;
      if (runwayFade > 0.05) {
        const rowY = horizonY + (h - horizonY) * 0.22;
        const lightCount = 10;
        const scrollShift = ((tel.phase === 'TAXI' || tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'LANDING')
          ? simTimeSec * 2.2
          : 0) % 1;
        for (let i = 0; i < lightCount; i++) {
          const rx = (((i - scrollShift) / lightCount + 1) % 1) * w;
          ctx.fillStyle = `rgba(245, 197, 66, ${(0.45 * runwayFade).toFixed(2)})`;
          ctx.fillRect(rx, rowY, 2.2, 1.8);
          ctx.fillStyle = `rgba(234, 236, 239, ${(0.28 * runwayFade).toFixed(2)})`;
          ctx.fillRect(rx + w * 0.04, rowY + (h - rowY) * 0.28, 2.6, 2);
        }
      }
    }

    // 6. Layered parallax clouds (recedes below aircraft during cruise, above/around during climb/descent)
    const cloudBandTop = lerp(horizonY - h * 0.16, horizonY + h * 0.015, clamp(altFrac * 1.15, 0, 1));
    const cloudBandHeight = lerp(h * 0.16, h * 0.44, altFrac);
    const cloudSpeedBase =
      tel.phase === 'CRUISE' ? 0.036 : tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'DESCENT' ? 0.06 : 0.008;

    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i];
      const layerSpeed = cloudSpeedBase * (c.layer === 0 ? 0.45 : c.layer === 1 ? 0.9 : 1.55);
      const wrapW = 1.4;
      const cx = ((((c.x - simTimeSec * layerSpeed) % wrapW) + wrapW) % wrapW - 0.2) * w;
      const cy = cloudBandTop + c.y * cloudBandHeight;
      const rx = c.w * w * 0.5;
      const ry = c.h * h * 0.5;

      const alphaBase =
        tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0.28
          : c.layer === 0
            ? 0.42
            : c.layer === 1
              ? 0.56
              : 0.72;

      const puffGrad = ctx.createLinearGradient(cx, cy - ry, cx, cy + ry);
      puffGrad.addColorStop(
        0,
        `rgba(${Math.round(sky.cloudTop[0] * c.shade)},${Math.round(sky.cloudTop[1] * c.shade)},${Math.round(sky.cloudTop[2] * c.shade)},${alphaBase.toFixed(2)})`
      );
      puffGrad.addColorStop(
        1,
        `rgba(${Math.round(sky.cloudBase[0])},${Math.round(sky.cloudBase[1])},${Math.round(sky.cloudBase[2])},${(alphaBase * 0.85).toFixed(2)})`
      );

      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = puffGrad;
      ctx.fill();
    }

    // 7. Aircraft wing & nacelle (wing & split modes)
    if (p.viewMode === 'wing' || p.viewMode === 'split') {
      const vibAmp =
        p.paused || tel.phase === 'BOARDING' || tel.phase === 'ARRIVED'
          ? 0
          : tel.phase === 'TAKEOFF_CLIMB' || tel.phase === 'LANDING'
            ? 1.15
            : tel.phase === 'TAXI'
              ? 0.65
              : 0.35;
      const vibY =
        vibAmp > 0
          ? Math.sin(simTimeSec * 11) * vibAmp * 0.45 + Math.sin(simTimeSec * 2.1) * vibAmp * 0.85
          : 0;
      drawWing(ctx, w, h, p.aircraft, sky, vibY, simTimeSec);
    }
  }

  function stopLoop(): void {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }

  function shouldAnimate(): boolean {
    const p = propsRef.current;
    if (p.viewMode === 'pure') return false;
    if (p.paused) return false;
    if (p.shade >= 0.995) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    return true;
  }

  function startLoop(): void {
    if (rafRef.current !== null) return;
    if (!shouldAnimate()) return;

    lastTickRef.current = performance.now();

    const loop = (now: number) => {
      rafRef.current = null;
      if (!shouldAnimate()) return;

      const elapsed = now - lastDrawRef.current;
      if (elapsed >= FRAME_INTERVAL_MS || lastDrawRef.current === 0) {
        const dtSec = Math.min((now - lastTickRef.current) / 1000, 0.12);
        lastTickRef.current = now;
        animTimeRef.current += dtSec;
        lastDrawRef.current = now;
        drawScene(animTimeRef.current);
      }

      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
  }

  // Lifecycle: ResizeObserver, visibilitychange, and 30 FPS RAF loop
  useEffect(() => {
    if (viewMode === 'pure') {
      stopLoop();
      return;
    }

    const frame = frameRef.current;
    if (!frame) return;

    const updateSize = () => {
      const rect = frame.getBoundingClientRect();
      sizeRef.current = { width: Math.floor(rect.width), height: Math.floor(rect.height) };
      if (!document.hidden && propsRef.current.shade < 0.995) {
        drawScene(animTimeRef.current);
        lastDrawRef.current = performance.now();
      }
    };

    updateSize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateSize);
      ro.observe(frame);
    } else {
      window.addEventListener('resize', updateSize);
    }

    const onVisibility = () => {
      if (document.hidden) {
        stopLoop();
      } else if (propsRef.current.shade < 0.995) {
        drawScene(animTimeRef.current);
        lastDrawRef.current = performance.now();
        startLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    startLoop();

    return () => {
      stopLoop();
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', updateSize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [viewMode, paused, isFullyShaded]);

  // Immediate crisp redraw when visual props change while paused
  useEffect(() => {
    if (viewMode === 'pure' || document.hidden || isFullyShaded) return;
    drawScene(animTimeRef.current);
    lastDrawRef.current = performance.now();
  }, [aircraft, telemetry, timeOfDay, viewMode, compact, origin, destination, isFullyShaded]);

  // Interactive shade calculation from vertical pointer position inside frame
  const applyShadeFromClientY = (clientY: number) => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = clamp((clientY - rect.top) / rect.height, 0, 1);
    onShadeChange(Math.round(ratio * 100) / 100);
  };

  const handleFramePointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    dragShadeRef.current = { active: true, pointerId: e.pointerId };
    setDraggingShade(true);
    applyShadeFromClientY(e.clientY);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
  };

  const handleFramePointerMove = (e: PointerEvent) => {
    const drag = dragShadeRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    applyShadeFromClientY(e.clientY);
  };

  const endShadeDrag = (e: PointerEvent) => {
    const drag = dragShadeRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;
    drag.active = false;
    setDraggingShade(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleShadeKeyDown = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.15 : 0.05;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      onShadeChange(clamp(Math.round((clampedShade + step) * 100) / 100, 0, 1));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onShadeChange(clamp(Math.round((clampedShade - step) * 100) / 100, 0, 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onShadeChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onShadeChange(1);
    }
  };

  // Pure Mode: zero canvas, zero RAF, serene distraction-free matte instrument view
  if (viewMode === 'pure') {
    return (
      <div class={`ff-window ff-window--pure ${compact ? 'ff-window--compact' : ''} ${className}`}>
        <div class="ff-pure">
          <div class="ff-pure__route">
            <span>{origin.iata}</span>
            <span class="ff-pure__arrow" aria-hidden="true">
              →
            </span>
            <span>{destination.iata}</span>
          </div>
          <div class="ff-pure__timer" aria-live="off">
            {formatRemaining(telemetry.remainingMs)}
          </div>
          <div class="ff-pure__rule" aria-hidden="true" />
          <div class="ff-pure__meta">
            <span>{aircraft.shortName}</span>
            <span class="ff-pure__sep" aria-hidden="true">
              /
            </span>
            <span class="ff-pure__phase">{formatPhase(telemetry.phase)}</span>
          </div>
        </div>
      </div>
    );
  }

  const shadePct = Math.round(clampedShade * 100);
  // Subtle ambient dimming of the cabin surround as shade closes (0..0.48 alpha)
  const ambientDimOpacity = (clampedShade * 0.48).toFixed(2);

  const rootClasses = [
    'ff-window',
    `ff-window--${viewMode}`,
    compact ? 'ff-window--compact' : '',
    draggingShade ? 'ff-window--dragging-shade' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div class={rootClasses}>
      <div class="ff-window__wall">
        <div
          class="ff-window__ambient-dim"
          style={{ opacity: ambientDimOpacity }}
          aria-hidden="true"
        />

        <div class="ff-window__bezel">
          <div
            ref={frameRef}
            class="ff-window__frame"
            role="slider"
            tabIndex={0}
            aria-label="Window shade"
            aria-orientation="vertical"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shadePct}
            aria-valuetext={`${shadePct}% closed`}
            onPointerDown={handleFramePointerDown}
            onPointerMove={handleFramePointerMove}
            onPointerUp={endShadeDrag}
            onPointerCancel={endShadeDrag}
            onKeyDown={handleShadeKeyDown}
          >
            <canvas
              ref={canvasRef}
              class="ff-window__canvas"
              aria-label={`Cabin window view looking outside ${aircraft.shortName}`}
            />

            <div
              class="ff-window__shade"
              style={{ height: `${shadePct}%` }}
              aria-hidden="true"
            >
              <div class="ff-window__shade-handle">
                <div class="ff-window__shade-grip" />
              </div>
            </div>

            <div class="ff-window__glass-rim" aria-hidden="true" />
          </div>
        </div>
      </div>

      <div class="ff-window__shade-indicator" aria-hidden="true">
        SHADE {shadePct}%
      </div>
    </div>
  );
}
