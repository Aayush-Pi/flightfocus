/**
 * Deterministic ICAO aircraft registration / tail-number generator
 * and ICAO aircraft type code resolver.
 * Zero external APIs; strictly follows country-specific registration formats.
 */

const SAFE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // Excludes I and O (US FAA / clean ICAO)
const ALL_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NON_ZERO_DIGITS = '123456789';
const DIGITS = '0123456789';

function hashStr(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickChars(seed: number, alphabet: string, count: number): string {
  let s = seed >>> 0;
  let out = '';
  for (let i = 0; i < count; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out += alphabet[s % alphabet.length];
  }
  return out;
}

const ICAO_TYPE_MAP: Record<string, string> = {
  a320neo: 'A20N',
  'a320neo ': 'A20N',
  a321xlr: 'A21N',
  'b737-max8': 'B38M',
  'b737 max 8': 'B38M',
  'e195-e2': 'E295',
  'a350-900': 'A359',
  'a380-800': 'A388',
  'b787-9': 'B789',
  'b777-300er': 'B77W',
  'b747-8': 'B748',
  'atr72-600': 'AT76',
  'atr 72-600': 'AT76',
  'dash8-400': 'DH8D',
  'dash 8-400': 'DH8D',
  concorde: 'CONC',
  g650er: 'GLF6',
  g650: 'GLF6',
  'citation-longitude': 'C700',
  'citation longitude': 'C700',
};

/**
 * Resolves a fleet ID or display name to its 4-character ICAO type designator (e.g. `B77W`, `A20N`).
 */
export function getIcaoAircraftCode(aircraftIdOrType: string): string {
  const key = aircraftIdOrType.trim().toLowerCase();
  if (ICAO_TYPE_MAP[key]) return ICAO_TYPE_MAP[key];
  if (key.includes('777')) return 'B77W';
  if (key.includes('787')) return 'B789';
  if (key.includes('350')) return 'A359';
  if (key.includes('380')) return 'A388';
  if (key.includes('747')) return 'B748';
  if (key.includes('321')) return 'A21N';
  if (key.includes('320')) return 'A20N';
  if (key.includes('737')) return 'B38M';
  if (key.includes('195')) return 'E295';
  if (key.includes('atr')) return 'AT76';
  if (key.includes('dash')) return 'DH8D';
  if (key.includes('concorde')) return 'CONC';
  if (key.includes('650')) return 'GLF6';
  if (key.includes('longitude')) return 'C700';
  return aircraftIdOrType.slice(0, 4).toUpperCase();
}

// Persistent signature suffix tokens for the 14 fleet aircraft so each airframe feels iconic.
const FLEET_SIGNATURE: Record<string, { letters3: string; letters4: string; digits3: string; digits2: string }> = {
  a320neo: { letters3: 'F32', letters4: 'FFAN', digits3: '320', digits2: '32' },
  a321xlr: { letters3: 'FXL', letters4: 'FFXL', digits3: '321', digits2: '21' },
  'b737-max8': { letters3: 'F73', letters4: 'FFMX', digits3: '738', digits2: '73' },
  'e195-e2': { letters3: 'FE9', letters4: 'FFEM', digits3: '195', digits2: '95' },
  'a350-900': { letters3: 'F35', letters4: 'FFWB', digits3: '350', digits2: '35' },
  'a380-800': { letters3: 'F38', letters4: 'FFSQ', digits3: '380', digits2: '38' },
  'b787-9': { letters3: 'F78', letters4: 'FFDL', digits3: '789', digits2: '78' },
  'b777-300er': { letters3: 'F77', letters4: 'FFTW', digits3: '773', digits2: '77' },
  'b747-8': { letters3: 'F74', letters4: 'FFQN', digits3: '748', digits2: '74' },
  'atr72-600': { letters3: 'FAT', letters4: 'FFAT', digits3: '726', digits2: '72' },
  'dash8-400': { letters3: 'FD8', letters4: 'FFDH', digits3: '408', digits2: '84' },
  concorde: { letters3: 'FSC', letters4: 'BOAC', digits3: '202', digits2: '02' },
  g650er: { letters3: 'F65', letters4: 'FFEX', digits3: '650', digits2: '65' },
  g650: { letters3: 'F65', letters4: 'FFEX', digits3: '650', digits2: '65' },
  'citation-longitude': { letters3: 'FCL', letters4: 'FFCL', digits3: '700', digits2: '70' },
};

// Carrier callsign prefix -> country override for realistic NPC tail numbers
const CARRIER_COUNTRY: Record<string, string> = {
  AIC: 'India',
  IGO: 'India',
  VTI: 'India',
  UAE: 'United Arab Emirates',
  QTR: 'Qatar',
  SIA: 'Singapore',
  BAW: 'United Kingdom',
  DLH: 'Germany',
  AFR: 'France',
  KLM: 'Netherlands',
  UAL: 'United States',
  DAL: 'United States',
  AAL: 'United States',
  ANA: 'Japan',
  JAL: 'Japan',
  QFA: 'Australia',
  ACA: 'Canada',
  ITA: 'Italy',
};

function formatCountryRegistration(
  country: string,
  seedStr: string,
  fleetSig?: { letters3: string; letters4: string; digits3: string; digits2: string },
): string {
  const c = country.trim().toLowerCase();
  const h = hashStr(`${c}:${seedStr}`);

  if (c === 'india') {
    const suffix = fleetSig ? fleetSig.letters3 : pickChars(h, ALL_LETTERS, 3);
    return `VT-${suffix}`;
  }
  if (c === 'united kingdom' || c === 'uk') {
    const suffix = fleetSig ? fleetSig.letters4 : pickChars(h, ALL_LETTERS, 4);
    return `G-${suffix}`;
  }
  if (c === 'germany') {
    const lead = fleetSig ? 'A' : 'AB'[h % 2];
    const rest = fleetSig ? fleetSig.letters4.slice(1) : pickChars(h >>> 2, ALL_LETTERS, 3);
    return `D-${lead}${rest}`;
  }
  if (c === 'france') {
    const lead = fleetSig ? 'H' : 'GH'[h % 2];
    const rest = fleetSig ? fleetSig.letters4.slice(1) : pickChars(h >>> 2, ALL_LETTERS, 3);
    return `F-${lead}${rest}`;
  }
  if (c === 'italy') {
    const suffix = fleetSig ? fleetSig.letters4 : pickChars(h, ALL_LETTERS, 4);
    return `I-${suffix}`;
  }
  if (c === 'united arab emirates' || c === 'uae') {
    const suffix = fleetSig ? `E${fleetSig.letters4.slice(2)}` : `E${pickChars(h, ALL_LETTERS, 2)}`;
    return `A6-${suffix}`;
  }
  if (c === 'qatar') {
    const suffix = fleetSig ? `A${fleetSig.letters4.slice(2)}` : `A${pickChars(h, ALL_LETTERS, 2)}`;
    return `A7-${suffix}`;
  }
  if (c === 'singapore') {
    const suffix = fleetSig ? `S${fleetSig.letters4.slice(2)}` : `S${pickChars(h, ALL_LETTERS, 2)}`;
    return `9V-${suffix}`;
  }
  if (c === 'japan') {
    // JAXXXX — no hyphen, 3 digits + 1 letter (no I/O)
    const d1 = NON_ZERO_DIGITS[h % NON_ZERO_DIGITS.length];
    const d23 = fleetSig ? fleetSig.digits2 : pickChars(h >>> 4, DIGITS, 2);
    const tail = pickChars(h >>> 10, SAFE_LETTERS, 1);
    return `JA${d1}${d23}${tail}`;
  }
  if (c === 'australia') {
    const suffix = fleetSig ? fleetSig.letters4.slice(1) : pickChars(h, ALL_LETTERS, 3);
    return `VH-${suffix}`;
  }
  if (c === 'canada') {
    const lead = h % 2 === 0 ? 'G' : 'F';
    const rest = fleetSig ? fleetSig.letters4.slice(1) : pickChars(h >>> 2, ALL_LETTERS, 3);
    return `C-${lead}${rest}`;
  }
  if (c === 'united states' || c === 'usa' || c === 'us') {
    // N###XX — no hyphen, no leading zero, no I or O
    const nums = fleetSig
      ? `${fleetSig.digits3[0] === '0' ? '3' : fleetSig.digits3[0]}${fleetSig.digits3.slice(1, 3)}`
      : `${NON_ZERO_DIGITS[h % NON_ZERO_DIGITS.length]}${pickChars(h >>> 4, DIGITS, 2)}`;
    const letters = fleetSig ? 'FF' : pickChars(h >>> 12, SAFE_LETTERS, 2);
    return `N${nums}${letters}`;
  }

  // Remaining global countries in airports.json
  const prefix3: Record<string, string> = {
    netherlands: 'PH-',
    spain: 'EC-',
    switzerland: 'HB-',
    turkey: 'TC-',
    austria: 'OE-',
    ireland: 'EI-',
    denmark: 'OY-',
    sweden: 'SE-',
    portugal: 'CS-',
    greece: 'SX-',
    norway: 'LN-',
    finland: 'OH-',
    poland: 'SP-',
    'czech republic': 'OK-',
    malaysia: '9M-',
    thailand: 'HS-',
    'new zealand': 'ZK-',
    brazil: 'PR-',
    mexico: 'XA-',
    'south africa': 'ZS-',
    egypt: 'SU-',
    'sri lanka': '4R-',
    nepal: '9N-',
    maldives: '8Q-',
    'hong kong': 'B-H',
  };

  if (prefix3[c]) {
    const pref = prefix3[c];
    const need = pref.endsWith('-') ? 3 : 2;
    const suffix = fleetSig ? fleetSig.letters4.slice(4 - need) : pickChars(h, ALL_LETTERS, need);
    return `${pref}${suffix}`;
  }
  if (c === 'china') {
    return `B-2${fleetSig ? fleetSig.digits3 : pickChars(h, DIGITS, 3)}`;
  }
  if (c === 'taiwan') {
    return `B-18${fleetSig ? fleetSig.digits3 : pickChars(h, DIGITS, 3)}`;
  }
  if (c === 'south korea') {
    return `HL7${fleetSig ? fleetSig.digits3 : pickChars(h, DIGITS, 3)}`;
  }

  // Clean fallback
  const fallback = fleetSig ? fleetSig.letters3 : pickChars(h, ALL_LETTERS, 3);
  return `VT-${fallback}`;
}

/**
 * Deterministic ICAO registration for the user's aircraft matched to the departure country.
 */
export function getFleetRegistration(aircraftId: string, originCountry = 'India'): string {
  const id = aircraftId.trim().toLowerCase();
  const sig = FLEET_SIGNATURE[id];
  return formatCountryRegistration(originCountry, `fleet:${id}`, sig);
}

/**
 * Deterministic ICAO registration for an ambient NPC aircraft based on its carrier callsign.
 */
export function getNpcRegistration(
  callsign: string,
  originCountry: string,
  aircraftType: string,
): string {
  const carrier = callsign.trim().toUpperCase().split(/\s+/)[0] ?? '';
  const country = CARRIER_COUNTRY[carrier] ?? originCountry;
  return formatCountryRegistration(country, `npc:${callsign}:${aircraftType}`);
}
