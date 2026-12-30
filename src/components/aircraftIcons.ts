import type { Aircraft, AircraftMarkerHandle, AircraftMarkerState } from '../types';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Braun / FlightFocus metallic/matte aviation palette — zero neon glows, zero CSS blur filters.
const COLOR_WING_HIGHLIGHT = '#E3E8F0';
const COLOR_ACCENT_DARK = '#131720';
const COLOR_ENGINE_DARK = '#131720';
const COLOR_PANEL_LINE = '#8590A2';
const COLOR_SHADOW = '#06080C';
const COLOR_NAV_PORT = '#E05252';
const COLOR_NAV_STBD = '#4CAF7D';
const COLOR_STROBE_TAIL = '#EAECEF';

interface AircraftGeometrySpec {
  shadowMarkup: string;
  bodyMarkup: (p: string) => string;
  navPort: [number, number];
  navStbd: [number, number];
  strobeTail: [number, number];
  contrails: Array<{ x: number; y: number; halfWidth: number; length: number }>;
}

const AIRCRAFT_ID_ALIASES: Record<string, string> = {
  g650: 'g650er',
};

function buildMaterialDefs(p: string): string {
  return (
    `<linearGradient id="${p}-fus" x1="0%" y1="0%" x2="100%" y2="0%">` +
      `<stop offset="0%" stop-color="#B0B8C5"/>` +
      `<stop offset="28%" stop-color="#DDE3EC"/>` +
      `<stop offset="50%" stop-color="#F4F6F9"/>` +
      `<stop offset="72%" stop-color="#D4DBE4"/>` +
      `<stop offset="100%" stop-color="#A8B1BF"/>` +
    `</linearGradient>` +
    `<linearGradient id="${p}-wl" x1="0%" y1="0%" x2="40%" y2="100%">` +
      `<stop offset="0%" stop-color="#DDE4ED"/>` +
      `<stop offset="55%" stop-color="#C0C8D4"/>` +
      `<stop offset="100%" stop-color="#98A2B0"/>` +
    `</linearGradient>` +
    `<linearGradient id="${p}-wr" x1="100%" y1="0%" x2="60%" y2="100%">` +
      `<stop offset="0%" stop-color="#DDE4ED"/>` +
      `<stop offset="55%" stop-color="#C0C8D4"/>` +
      `<stop offset="100%" stop-color="#98A2B0"/>` +
    `</linearGradient>` +
    `<linearGradient id="${p}-eng" x1="0%" y1="0%" x2="100%" y2="0%">` +
      `<stop offset="0%" stop-color="#9AA3B2"/>` +
      `<stop offset="45%" stop-color="#ECEFF4"/>` +
      `<stop offset="100%" stop-color="#A5AEBC"/>` +
    `</linearGradient>` +
    `<linearGradient id="${p}-tail" x1="0%" y1="0%" x2="100%" y2="0%">` +
      `<stop offset="0%" stop-color="#AAB3C0"/>` +
      `<stop offset="50%" stop-color="#E7ECF2"/>` +
      `<stop offset="100%" stop-color="#9CA6B4"/>` +
    `</linearGradient>`
  );
}

const AIRCRAFT_SPECS: Record<string, AircraftGeometrySpec> = {
  // 1. Airbus A320neo: narrowbody twinjet, swept wings, upturned sharklets, twin underwing turbofans
  a320neo: {
    shadowMarkup: `
      <path d="M32 6 C33.9 6 34.7 10 34.7 15 L34.7 45 C34.7 51 33.4 55.5 32 58.2 C30.6 55.5 29.3 51 29.3 45 L29.3 15 C29.3 10 30.1 6 32 6 Z"/>
      <path d="M29.4 23 L7.6 36.2 L7.2 39 L29.4 33.4 Z"/>
      <path d="M34.6 23 L56.4 36.2 L56.8 39 L34.6 33.4 Z"/>
      <rect x="20.7" y="23.5" width="3.8" height="8.8" rx="1.6"/>
      <rect x="39.5" y="23.5" width="3.8" height="8.8" rx="1.6"/>
      <path d="M30.4 50 L21.4 55.8 L21.6 57.6 L32 55.8 L42.4 57.6 L42.6 55.8 L33.6 50 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="20.7" y="23.5" width="3.8" height="8.8" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="21.1" y="23.7" width="3" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="21.8" y="31.4" width="1.6" height="1.5" fill="${COLOR_PANEL_LINE}"/>
      <rect x="39.5" y="23.5" width="3.8" height="8.8" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="39.9" y="23.7" width="3" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="40.6" y="31.4" width="1.6" height="1.5" fill="${COLOR_PANEL_LINE}"/>

      <path d="M29.4 23 L8 36.3 L7.6 38.9 L29.4 33.4 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34.6 23 L56 36.3 L56.4 38.9 L34.6 33.4 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.2 23.6 L8.6 36.3 M34.8 23.6 L55.4 36.3" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.85"/>
      <path d="M26 28.5 L12.5 36.5 M38 28.5 L51.5 36.5" stroke="${COLOR_PANEL_LINE}" stroke-width="0.5" stroke-opacity="0.7"/>

      <path d="M8.1 35.9 L6.9 37.8 L7.4 39.2 L8.4 38.6 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M55.9 35.9 L57.1 37.8 L56.6 39.2 L55.6 38.6 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M30.5 50.2 L21.4 55.8 L21.7 57.5 L31.2 55.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M33.5 50.2 L42.6 55.8 L42.3 57.5 L32.8 55.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>

      <path d="M32 6 C33.9 6 34.7 10 34.7 15 L34.7 45 C34.7 51 33.4 55.5 32 58.2 C30.6 55.5 29.3 51 29.3 45 L29.3 15 C29.3 10 30.1 6 32 6 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="13" x2="32" y2="47" stroke="#FFFFFF" stroke-width="0.5" stroke-opacity="0.45"/>
      <path d="M30.1 10.6 C30.8 9.2 33.2 9.2 33.9 10.6 L33.5 11.7 C32.8 10.9 31.2 10.9 30.5 11.7 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 47.4 L32.75 58 L31.25 58 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [7.2, 38.2],
    navStbd: [56.8, 38.2],
    strobeTail: [32, 58.4],
    contrails: [
      { x: 22.6, y: 32.8, halfWidth: 1.45, length: 42 },
      { x: 41.4, y: 32.8, halfWidth: 1.45, length: 42 },
    ],
  },

  // 2. Airbus A321XLR: stretched narrowbody twinjet, longer fuselage, sharklets, high-capacity proportions
  a321xlr: {
    shadowMarkup: `
      <path d="M32 3.8 C33.9 3.8 34.7 7.8 34.7 13 L34.7 48 C34.7 53.5 33.4 57.6 32 60.4 C30.6 57.6 29.3 53.5 29.3 48 L29.3 13 C29.3 7.8 30.1 3.8 32 3.8 Z"/>
      <path d="M29.4 23.6 L7.2 37.2 L6.8 40 L29.4 34.2 Z"/>
      <path d="M34.6 23.6 L56.8 37.2 L57.2 40 L34.6 34.2 Z"/>
      <rect x="20.4" y="24" width="4" height="9.2" rx="1.6"/>
      <rect x="39.6" y="24" width="4" height="9.2" rx="1.6"/>
      <path d="M30.4 52 L21 57.8 L21.3 59.6 L32 57.8 L42.7 59.6 L43 57.8 L33.6 52 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="20.4" y="24" width="4" height="9.2" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="20.8" y="24.2" width="3.2" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="21.6" y="32.3" width="1.6" height="1.5" fill="${COLOR_PANEL_LINE}"/>
      <rect x="39.6" y="24" width="4" height="9.2" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="40" y="24.2" width="3.2" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="40.8" y="32.3" width="1.6" height="1.5" fill="${COLOR_PANEL_LINE}"/>

      <path d="M29.4 23.6 L7.6 37.2 L7.2 39.8 L29.4 34.2 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34.6 23.6 L56.4 37.2 L56.8 39.8 L34.6 34.2 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.2 24.2 L8.2 37.2 M34.8 24.2 L55.8 37.2" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.85"/>
      <path d="M26 29.2 L12.2 37.4 M38 29.2 L51.8 37.4" stroke="${COLOR_PANEL_LINE}" stroke-width="0.5" stroke-opacity="0.7"/>

      <path d="M7.8 36.8 L6.5 38.8 L7 40.2 L8.1 39.5 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M56.2 36.8 L57.5 38.8 L57 40.2 L55.9 39.5 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M30.4 52 L21 57.8 L21.3 59.5 L31.2 57.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M33.6 52 L43 57.8 L42.7 59.5 L32.8 57.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>

      <path d="M32 3.8 C33.9 3.8 34.7 7.8 34.7 13 L34.7 48 C34.7 53.5 33.4 57.6 32 60.4 C30.6 57.6 29.3 53.5 29.3 48 L29.3 13 C29.3 7.8 30.1 3.8 32 3.8 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="11.5" x2="32" y2="49.5" stroke="#FFFFFF" stroke-width="0.5" stroke-opacity="0.45"/>
      <path d="M30.1 8.5 C30.8 7.1 33.2 7.1 33.9 8.5 L33.5 9.6 C32.8 8.8 31.2 8.8 30.5 9.6 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 49.4 L32.75 60.1 L31.25 60.1 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [6.8, 39.2],
    navStbd: [57.2, 39.2],
    strobeTail: [32, 60.5],
    contrails: [
      { x: 22.4, y: 33.8, halfWidth: 1.5, length: 44 },
      { x: 41.6, y: 33.8, halfWidth: 1.5, length: 44 },
    ],
  },

  // 3. Boeing 737 MAX 8: crisp split-scimitar wingtips, slightly sharper nose, chevron LEAP-1B nacelles
  'b737-max8': {
    shadowMarkup: `
      <path d="M32 5.4 C33.7 5.4 34.6 9.5 34.6 15 L34.6 46 C34.6 51.5 33.3 55.8 32 58.6 C30.7 55.8 29.4 51.5 29.4 46 L29.4 15 C29.4 9.5 30.3 5.4 32 5.4 Z"/>
      <path d="M29.5 23.6 L7 36.8 L7.5 39.2 L29.5 33.4 Z"/>
      <path d="M34.5 23.6 L57 36.8 L56.5 39.2 L34.5 33.4 Z"/>
      <rect x="20.8" y="23.4" width="3.9" height="9" rx="1.6"/>
      <rect x="39.3" y="23.4" width="3.9" height="9" rx="1.6"/>
      <path d="M30.5 50.6 L21.4 56 L21.8 57.6 L32 55.8 L42.2 57.6 L42.6 56 L33.5 50.6 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M20.8 25.2 C20.8 23.9 21.6 23.4 22.75 23.4 C23.9 23.4 24.7 23.9 24.7 25.2 L24.7 31.6 L24 32.5 L23.3 31.8 L22.75 32.6 L22.2 31.8 L21.5 32.5 L20.8 31.6 Z" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="21.3" y="23.7" width="2.9" height="1.7" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <path d="M39.3 25.2 C39.3 23.9 40.1 23.4 41.25 23.4 C42.4 23.4 43.2 23.9 43.2 25.2 L43.2 31.6 L42.5 32.5 L41.8 31.8 L41.25 32.6 L40.7 31.8 L40 32.5 L39.3 31.6 Z" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="39.8" y="23.7" width="2.9" height="1.7" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M29.5 23.6 L7.8 36.8 L7.5 39 L29.5 33.4 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34.5 23.6 L56.2 36.8 L56.5 39 L34.5 33.4 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.3 24.2 L8.3 36.8 M34.7 24.2 L55.7 36.8" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.85"/>
      <path d="M26 28.8 L12 36.8 M38 28.8 L52 36.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.5" stroke-opacity="0.7"/>

      <!-- Distinct split-scimitar wingtips -->
      <path d="M7.9 36.6 L5.9 35.8 L6.8 37.8 L5.7 39.8 L7.7 39.1 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M56.1 36.6 L58.1 35.8 L57.2 37.8 L58.3 39.8 L56.3 39.1 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M30.5 50.6 L21.4 56 L21.8 57.5 L31.2 55.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M33.5 50.6 L42.6 56 L42.2 57.5 L32.8 55.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>

      <path d="M32 5.4 C33.7 5.4 34.6 9.5 34.6 15 L34.6 46 C34.6 51.5 33.3 55.8 32 58.6 C30.7 55.8 29.4 51.5 29.4 46 L29.4 15 C29.4 9.5 30.3 5.4 32 5.4 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="12.5" x2="32" y2="47.5" stroke="#FFFFFF" stroke-width="0.5" stroke-opacity="0.45"/>
      <path d="M30.1 10.2 C30.8 8.7 33.2 8.7 33.9 10.2 L33.5 11.4 C32.7 10.5 31.3 10.5 30.5 11.4 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 47.6 L32.7 58.3 L31.3 58.3 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [6.4, 38.2],
    navStbd: [57.6, 38.2],
    strobeTail: [32, 58.7],
    contrails: [
      { x: 22.75, y: 32.8, halfWidth: 1.45, length: 42 },
      { x: 41.25, y: 32.8, halfWidth: 1.45, length: 42 },
    ],
  },

  // 4. Embraer E195-E2: slender regional jet fuselage, high-aspect raked wings, compact PW1900G nacelles
  'e195-e2': {
    shadowMarkup: `
      <path d="M32 7.2 C33.5 7.2 34.1 11 34.1 16 L34.1 46 C34.1 51 33.1 55.2 32 57.8 C30.9 55.2 29.9 51 29.9 46 L29.9 16 C29.9 11 30.5 7.2 32 7.2 Z"/>
      <path d="M29.9 24.4 L6.4 36.2 L7.2 38.2 L29.9 32.8 Z"/>
      <path d="M34.1 24.4 L57.6 36.2 L56.8 38.2 L34.1 32.8 Z"/>
      <rect x="21.6" y="23.8" width="3.5" height="8.2" rx="1.5"/>
      <rect x="38.9" y="23.8" width="3.5" height="8.2" rx="1.5"/>
      <path d="M30.8 50.6 L22.2 55.6 L22.5 57.1 L32 55.6 L41.5 57.1 L41.8 55.6 L33.2 50.6 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="21.6" y="23.8" width="3.5" height="8.2" rx="1.5" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="22" y="24" width="2.7" height="1.6" rx="0.55" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="22.6" y="31.2" width="1.5" height="1.4" fill="${COLOR_PANEL_LINE}"/>
      <rect x="38.9" y="23.8" width="3.5" height="8.2" rx="1.5" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="39.3" y="24" width="2.7" height="1.6" rx="0.55" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="39.9" y="31.2" width="1.5" height="1.4" fill="${COLOR_PANEL_LINE}"/>

      <path d="M29.9 24.4 L9.2 33.4 L6.4 36.6 L7.3 37.9 L12.4 35.6 L29.9 32.8 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34.1 24.4 L54.8 33.4 L57.6 36.6 L56.7 37.9 L51.6 35.6 L34.1 32.8 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.7 25 L9.3 33.8 L7 36.6 M34.3 25 L54.7 33.8 L57 36.6" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.85"/>
      <path d="M26.5 29.2 L12.5 34.8 M37.5 29.2 L51.5 34.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.5" stroke-opacity="0.7"/>

      <path d="M30.8 50.6 L22.2 55.6 L22.5 57.1 L31.3 55.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.58" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M33.2 50.6 L41.8 55.6 L41.5 57.1 L32.7 55.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.58" stroke-opacity="0.58" stroke-linejoin="round"/>

      <path d="M32 7.2 C33.5 7.2 34.1 11 34.1 16 L34.1 46 C34.1 51 33.1 55.2 32 57.8 C30.9 55.2 29.9 51 29.9 46 L29.9 16 C29.9 11 30.5 7.2 32 7.2 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.68" stroke-opacity="0.62"/>
      <line x1="32" y1="14" x2="32" y2="48" stroke="#FFFFFF" stroke-width="0.45" stroke-opacity="0.45"/>
      <path d="M30.4 11.4 C31 10.1 33 10.1 33.6 11.4 L33.2 12.5 C32.6 11.8 31.4 11.8 30.8 12.5 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 48.4 L32.6 57.6 L31.4 57.6 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [6.8, 37.2],
    navStbd: [57.2, 37.2],
    strobeTail: [32, 57.9],
    contrails: [
      { x: 23.35, y: 32.4, halfWidth: 1.35, length: 40 },
      { x: 40.65, y: 32.4, halfWidth: 1.35, length: 40 },
    ],
  },

  // 5. Airbus A350-900: graceful curved high-aspect wing, blended tips, dark curved cockpit mask
  'a350-900': {
    shadowMarkup: `
      <path d="M32 4 C34.3 4 35.3 8.5 35.3 14.5 L35.3 46 C35.3 52.5 33.8 57.5 32 60 C30.2 57.5 28.7 52.5 28.7 46 L28.7 14.5 C28.7 8.5 29.7 4 32 4 Z"/>
      <path d="M28.8 22.5 Q16 30 3.6 41.2 L4.4 43 Q16 36.2 28.8 34.4 Z"/>
      <path d="M35.2 22.5 Q48 30 60.4 41.2 L59.6 43 Q48 36.2 35.2 34.4 Z"/>
      <rect x="19" y="23.4" width="4.4" height="10.2" rx="1.9"/>
      <rect x="40.6" y="23.4" width="4.4" height="10.2" rx="1.9"/>
      <path d="M30.4 51.5 L20 57.8 L20.4 59.3 L32 57.3 L43.6 59.3 L44 57.8 L33.6 51.5 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="19" y="23.4" width="4.4" height="10.2" rx="1.9" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="19.5" y="23.6" width="3.4" height="2" rx="0.7" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="20.4" y="32.7" width="1.6" height="1.9" fill="${COLOR_PANEL_LINE}"/>
      <rect x="40.6" y="23.4" width="4.4" height="10.2" rx="1.9" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="41.1" y="23.6" width="3.4" height="2" rx="0.7" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="42" y="32.7" width="1.6" height="1.9" fill="${COLOR_PANEL_LINE}"/>

      <path d="M28.8 22.5 Q16 30.2 3.8 41.2 L4.4 42.9 Q16.2 35.8 28.8 34.4 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M35.2 22.5 Q48 30.2 60.2 41.2 L59.6 42.9 Q47.8 35.8 35.2 34.4 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M28.6 23.1 Q16 30.7 4.4 41.1 M35.4 23.1 Q48 30.7 59.6 41.1" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.9" stroke-opacity="0.88"/>
      <path d="M25.5 29.2 Q16 34.2 8.2 39.2 M38.5 29.2 Q48 34.2 55.8 39.2" fill="none" stroke="${COLOR_PANEL_LINE}" stroke-width="0.5" stroke-opacity="0.68"/>

      <path d="M4.2 40.9 L3 42.4 L3.8 43.2 L4.9 42.4 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M59.8 40.9 L61 42.4 L60.2 43.2 L59.1 42.4 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M30.4 51.5 L20 57.8 L20.4 59.2 L31.2 57.2 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>
      <path d="M33.6 51.5 L44 57.8 L43.6 59.2 L32.8 57.2 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>

      <path d="M32 4 C34.3 4 35.3 8.5 35.3 14.5 L35.3 46 C35.3 52.5 33.8 57.5 32 60 C30.2 57.5 28.7 52.5 28.7 46 L28.7 14.5 C28.7 8.5 29.7 4 32 4 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="12" x2="32" y2="49" stroke="#FFFFFF" stroke-width="0.55" stroke-opacity="0.45"/>
      <path d="M29.4 9.5 C30.4 7.7 33.6 7.7 34.6 9.5 L34.2 11 C33.1 10 30.9 10 29.8 11 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 49 L32.8 59.6 L31.2 59.6 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [3.4, 42.3],
    navStbd: [60.6, 42.3],
    strobeTail: [32, 60.2],
    contrails: [
      { x: 21.2, y: 34.3, halfWidth: 1.75, length: 44 },
      { x: 42.8, y: 34.3, halfWidth: 1.75, length: 44 },
    ],
  },

  // 6. Airbus A380-800: massive full-length double-deck widebody, broad chord wings, 4 engines, wingtip fences
  'a380-800': {
    shadowMarkup: `
      <path d="M32 3.2 C35.5 3.2 36.6 8.2 36.6 15.5 L36.6 47.5 C36.6 53.5 34.8 57.6 32 60.4 C29.2 57.6 27.4 53.5 27.4 47.5 L27.4 15.5 C27.4 8.2 28.5 3.2 32 3.2 Z"/>
      <path d="M27.6 20 L2.6 37.8 L3.2 42.2 L12 40.4 L27.6 37.6 Z"/>
      <path d="M36.4 20 L61.4 37.8 L60.8 42.2 L52 40.4 L36.4 37.6 Z"/>
      <rect x="18.2" y="23.2" width="4.1" height="9.4" rx="1.7"/>
      <rect x="41.7" y="23.2" width="4.1" height="9.4" rx="1.7"/>
      <rect x="10.4" y="30" width="3.7" height="8.4" rx="1.5"/>
      <rect x="49.9" y="30" width="3.7" height="8.4" rx="1.5"/>
      <path d="M29.4 51.6 L18 58.6 L18.6 60.5 L32 58.3 L45.4 60.5 L46 58.6 L34.6 51.6 Z"/>
    `,
    bodyMarkup: (p) => `
      <!-- 4 underwing engines -->
      <rect x="18.2" y="23.2" width="4.1" height="9.4" rx="1.7" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.62"/>
      <rect x="18.6" y="23.4" width="3.3" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="41.7" y="23.2" width="4.1" height="9.4" rx="1.7" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.62"/>
      <rect x="42.1" y="23.4" width="3.3" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="10.4" y="30" width="3.7" height="8.4" rx="1.5" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.62"/>
      <rect x="10.8" y="30.2" width="2.9" height="1.6" rx="0.55" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="49.9" y="30" width="3.7" height="8.4" rx="1.5" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.62"/>
      <rect x="50.3" y="30.2" width="2.9" height="1.6" rx="0.55" fill="${COLOR_ENGINE_DARK}"/>

      <!-- Massive broad-chord swept wings -->
      <path d="M27.6 20 L2.9 37.8 L3.4 42 L12.2 40.3 L27.6 37.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M36.4 20 L61.1 37.8 L60.6 42 L51.8 40.3 L36.4 37.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M27.4 20.8 L3.6 37.9 M36.6 20.8 L60.4 37.9" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.95" stroke-opacity="0.88"/>
      <path d="M24.8 30.8 L8.5 39.2 M39.2 30.8 L55.5 39.2" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.72"/>

      <!-- Wingtip fences -->
      <rect x="2.2" y="37.4" width="1.2" height="5" rx="0.3" fill="${COLOR_ACCENT_DARK}"/>
      <rect x="60.6" y="37.4" width="1.2" height="5" rx="0.3" fill="${COLOR_ACCENT_DARK}"/>

      <!-- Wide horizontal tailplane -->
      <path d="M29.4 51.6 L18 58.6 L18.6 60.4 L31.2 58.2 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>
      <path d="M34.6 51.6 L46 58.6 L45.4 60.4 L32.8 58.2 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>

      <!-- Full-length double-deck widebody fuselage -->
      <path d="M32 3.2 C35.5 3.2 36.6 8.2 36.6 15.5 L36.6 47.5 C36.6 53.5 34.8 57.6 32 60.4 C29.2 57.6 27.4 53.5 27.4 47.5 L27.4 15.5 C27.4 8.2 28.5 3.2 32 3.2 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.72" stroke-opacity="0.65"/>
      <!-- Full-length upper-deck crown highlight -->
      <path d="M32 7.2 C34 7.2 34.7 11.2 34.7 16.5 L34.7 46 C34.7 50.5 33.6 53.4 32 54.4 C30.4 53.4 29.3 50.5 29.3 46 L29.3 16.5 C29.3 11.2 30 7.2 32 7.2 Z" fill="#F8FAFC" fill-opacity="0.6" stroke="${COLOR_PANEL_LINE}" stroke-width="0.45" stroke-opacity="0.75"/>
      <path d="M29.8 9.2 C30.7 7.6 33.3 7.6 34.2 9.2 L33.8 10.5 C32.9 9.7 31.1 9.7 30.2 10.5 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 48.2 L33 59.8 L31 59.8 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.58" stroke-opacity="0.55"/>
    `,
    navPort: [2.8, 39.8],
    navStbd: [61.2, 39.8],
    strobeTail: [32, 60.6],
    contrails: [
      { x: 12.25, y: 38.6, halfWidth: 1.35, length: 42 },
      { x: 20.25, y: 32.8, halfWidth: 1.6, length: 46 },
      { x: 43.75, y: 32.8, halfWidth: 1.6, length: 46 },
      { x: 51.75, y: 38.6, halfWidth: 1.35, length: 42 },
    ],
  },

  // 7. Boeing 787-9 Dreamliner: smooth crescent swept raked wings, scalloped chevron twin engines
  'b787-9': {
    shadowMarkup: `
      <path d="M32 4.5 C34.2 4.5 35.2 9 35.2 14.5 L35.2 46 C35.2 52 33.7 56.8 32 59.6 C30.3 56.8 28.8 52 28.8 46 L28.8 14.5 C28.8 9 29.8 4.5 32 4.5 Z"/>
      <path d="M28.9 22 C20 27 11.5 33.5 3.6 43.2 C10.5 38.6 18.5 35.2 28.9 33.8 Z"/>
      <path d="M35.1 22 C44 27 52.5 33.5 60.4 43.2 C53.5 38.6 45.5 35.2 35.1 33.8 Z"/>
      <rect x="19.3" y="23.2" width="4.4" height="9.6" rx="1.8"/>
      <rect x="40.3" y="23.2" width="4.4" height="9.6" rx="1.8"/>
      <path d="M30.5 51.2 C26.5 53.2 22.8 55.6 20.2 58.6 L32 57.1 L43.8 58.6 C41.2 55.6 37.5 53.2 33.5 51.2 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M19.3 25 C19.3 23.6 20.3 23.2 21.5 23.2 C22.7 23.2 23.7 23.6 23.7 25 L23.7 31.8 L22.9 32.8 L22.2 32 L21.5 32.9 L20.8 32 L20.1 32.8 L19.3 31.8 Z" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="19.8" y="23.5" width="3.4" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <path d="M40.3 25 C40.3 23.6 41.3 23.2 42.5 23.2 C43.7 23.2 44.7 23.6 44.7 25 L44.7 31.8 L43.9 32.8 L43.2 32 L42.5 32.9 L41.8 32 L41.1 32.8 L40.3 31.8 Z" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <rect x="40.8" y="23.5" width="3.4" height="1.8" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M28.9 22 C20 27 11.4 33.6 3.7 43.3 C10.6 38.6 18.6 35.1 28.9 33.8 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M35.1 22 C44 27 52.6 33.6 60.3 43.3 C53.4 38.6 45.4 35.1 35.1 33.8 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M28.7 22.6 C20 27.6 11.8 33.9 4.5 42.8 M35.3 22.6 C44 27.6 52.2 33.9 59.5 42.8" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.9" stroke-opacity="0.88"/>

      <path d="M30.5 51.2 C26.6 53.2 22.9 55.5 20.3 58.6 L31.2 57.1 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>
      <path d="M33.5 51.2 C37.4 53.2 41.1 55.5 43.7 58.6 L32.8 57.1 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>

      <path d="M32 4.5 C34.2 4.5 35.2 9 35.2 14.5 L35.2 46 C35.2 52 33.7 56.8 32 59.6 C30.3 56.8 28.8 52 28.8 46 L28.8 14.5 C28.8 9 29.8 4.5 32 4.5 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="12" x2="32" y2="48.5" stroke="#FFFFFF" stroke-width="0.55" stroke-opacity="0.45"/>
      <path d="M29.8 9.8 C30.6 8.3 33.4 8.3 34.2 9.8 L33.7 11 C32.8 10.2 31.2 10.2 30.3 11 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 48.6 L32.75 59.2 L31.25 59.2 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [3.9, 43],
    navStbd: [60.1, 43],
    strobeTail: [32, 59.8],
    contrails: [
      { x: 21.5, y: 32.8, halfWidth: 1.7, length: 44 },
      { x: 42.5, y: 32.8, halfWidth: 1.7, length: 44 },
    ],
  },

  // 8. Boeing 777-300ER: stretched heavy widebody, huge twin GE90 nacelles, dramatic raked wingtips
  'b777-300er': {
    shadowMarkup: `
      <path d="M32 2.4 C34.5 2.4 35.5 7 35.5 13 L35.5 48 C35.5 54 34 58.8 32 62 C30 58.8 28.5 54 28.5 48 L28.5 13 C28.5 7 29.5 2.4 32 2.4 Z"/>
      <path d="M28.6 22 L7.8 35.6 L2.8 42.4 L4.2 43.2 L12.4 38.6 L28.6 35.8 Z"/>
      <path d="M35.4 22 L56.2 35.6 L61.2 42.4 L59.8 43.2 L51.6 38.6 L35.4 35.8 Z"/>
      <rect x="18.2" y="22.4" width="5.2" height="11.6" rx="2.1"/>
      <rect x="40.6" y="22.4" width="5.2" height="11.6" rx="2.1"/>
      <path d="M30.2 52.8 L18.4 59.4 L19 61 L32 59 L45 61 L45.6 59.4 L33.8 52.8 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="18.2" y="22.4" width="5.2" height="11.6" rx="2.1" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.65"/>
      <rect x="18.8" y="22.7" width="4" height="2.2" rx="0.8" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="20" y="33.2" width="1.6" height="2" fill="${COLOR_PANEL_LINE}"/>
      <rect x="40.6" y="22.4" width="5.2" height="11.6" rx="2.1" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.65"/>
      <rect x="41.2" y="22.7" width="4" height="2.2" rx="0.8" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="42.4" y="33.2" width="1.6" height="2" fill="${COLOR_PANEL_LINE}"/>

      <path d="M28.6 22 L7.8 35.6 L2.9 42.3 L4.2 43.1 L12.4 38.6 L28.6 35.8 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M35.4 22 L56.2 35.6 L61.1 42.3 L59.8 43.1 L51.6 38.6 L35.4 35.8 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M28.4 22.6 L8.1 35.9 L3.7 41.9 M35.6 22.6 L55.9 35.9 L60.3 41.9" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.95" stroke-opacity="0.88"/>
      <path d="M26.2 29.8 L11.5 37.8 M37.8 29.8 L52.5 37.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.7"/>

      <path d="M30.2 52.8 L18.4 59.4 L19 60.9 L31.2 59 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>
      <path d="M33.8 52.8 L45.6 59.4 L45 60.9 L32.8 59 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>

      <path d="M32 2.4 C34.5 2.4 35.5 7 35.5 13 L35.5 48 C35.5 54 34 58.8 32 62 C30 58.8 28.5 54 28.5 48 L28.5 13 C28.5 7 29.5 2.4 32 2.4 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <line x1="32" y1="10" x2="32" y2="50" stroke="#FFFFFF" stroke-width="0.55" stroke-opacity="0.45"/>
      <path d="M29.6 7.8 C30.5 6.3 33.5 6.3 34.4 7.8 L33.9 9 C33 8.2 31 8.2 30.1 9 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 50 L32.8 61.5 L31.2 61.5 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [3.1, 42.3],
    navStbd: [60.9, 42.3],
    strobeTail: [32, 62.1],
    contrails: [
      { x: 20.8, y: 34.8, halfWidth: 2, length: 46 },
      { x: 43.2, y: 34.8, halfWidth: 2, length: 46 },
    ],
  },

  // 9. Boeing 747-8: iconic 4-engine quadjet with upper-deck hump shading and sharply swept raked wings
  'b747-8': {
    shadowMarkup: `
      <path d="M32 3 C34.8 3 35.8 7.5 35.8 14 L35.8 47.5 C35.8 53.5 34.2 58 32 61 C29.8 58 28.2 53.5 28.2 47.5 L28.2 14 C28.2 7.5 29.2 3 32 3 Z"/>
      <path d="M28.4 18.8 L2.8 44.2 L3.8 46.2 L12.5 42.4 L28.4 36.2 Z"/>
      <path d="M35.6 18.8 L61.2 44.2 L60.2 46.2 L51.5 42.4 L35.6 36.2 Z"/>
      <rect x="18.6" y="25.2" width="3.8" height="8.6" rx="1.6"/>
      <rect x="41.6" y="25.2" width="3.8" height="8.6" rx="1.6"/>
      <rect x="11.2" y="33" width="3.4" height="7.6" rx="1.4"/>
      <rect x="49.4" y="33" width="3.4" height="7.6" rx="1.4"/>
      <path d="M30 51.5 L18.2 59.4 L18.8 61.1 L32 58.6 L45.2 61.1 L45.8 59.4 L34 51.5 Z"/>
    `,
    bodyMarkup: (p) => `
      <rect x="18.6" y="25.2" width="3.8" height="8.6" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="19" y="25.4" width="3" height="1.6" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="41.6" y="25.2" width="3.8" height="8.6" rx="1.6" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="42" y="25.4" width="3" height="1.6" rx="0.6" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="11.2" y="33" width="3.4" height="7.6" rx="1.4" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="11.6" y="33.2" width="2.6" height="1.5" rx="0.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="49.4" y="33" width="3.4" height="7.6" rx="1.4" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="49.8" y="33.2" width="2.6" height="1.5" rx="0.5" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M28.4 18.8 L3 44.2 L3.9 46 L12.5 42.3 L28.4 36.2 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M35.6 18.8 L61 44.2 L60.1 46 L51.5 42.3 L35.6 36.2 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M28.1 19.6 L3.8 44.1 M35.9 19.6 L60.2 44.1" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.9" stroke-opacity="0.88"/>
      <path d="M25.5 29 L9.8 41.8 M38.5 29 L54.2 41.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.7"/>

      <path d="M30 51.5 L18.2 59.4 L18.8 61 L31.2 58.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>
      <path d="M34 51.5 L45.8 59.4 L45.2 61 L32.8 58.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58"/>

      <path d="M32 3 C34.8 3 35.8 7.5 35.8 14 L35.8 47.5 C35.8 53.5 34.2 58 32 61 C29.8 58 28.2 53.5 28.2 47.5 L28.2 14 C28.2 7.5 29.2 3 32 3 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <!-- Upper-deck hump shading -->
      <path d="M32 6.8 C33.9 6.8 34.6 10.5 34.5 16.5 C34.4 20.5 33.4 24 32 25.4 C30.6 24 29.6 20.5 29.5 16.5 C29.4 10.5 30.1 6.8 32 6.8 Z" fill="#F8FAFC" stroke="${COLOR_PANEL_LINE}" stroke-width="0.6" stroke-opacity="0.85"/>
      <path d="M30.1 9.6 C30.9 8.2 33.1 8.2 33.9 9.6 L33.5 10.8 C32.7 10 31.3 10 30.5 10.8 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 49.5 L32.8 60.5 L31.2 60.5 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.55"/>
    `,
    navPort: [3.2, 45.1],
    navStbd: [60.8, 45.1],
    strobeTail: [32, 61.2],
    contrails: [
      { x: 12.9, y: 40.6, halfWidth: 1.3, length: 42 },
      { x: 20.5, y: 33.8, halfWidth: 1.5, length: 46 },
      { x: 43.5, y: 33.8, halfWidth: 1.5, length: 46 },
      { x: 51.1, y: 40.6, halfWidth: 1.3, length: 42 },
    ],
  },

  // 10. ATR 72-600: regional high-wing straight-wing turboprop with twin prop discs and T-tail (0 contrails)
  'atr72-600': {
    shadowMarkup: `
      <path d="M32 9 C33.7 9 34.4 12.5 34.4 17 L34.4 45 C34.4 50 33.3 54 32 56.8 C30.7 54 29.6 50 29.6 45 L29.6 17 C29.6 12.5 30.3 9 32 9 Z"/>
      <path d="M6 25 L58 25 L58 28.4 L34.4 29.4 L29.6 29.4 L6 28.4 Z"/>
      <rect x="20.6" y="19" width="3.2" height="12.2" rx="1.2"/>
      <rect x="40.2" y="19" width="3.2" height="12.2" rx="1.2"/>
      <path d="M21.5 52.8 L42.5 52.8 L42.2 55.8 L32 56.6 L21.8 55.8 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M32 9 C33.7 9 34.4 12.5 34.4 17 L34.4 45 C34.4 50 33.3 54 32 56.8 C30.7 54 29.6 50 29.6 45 L29.6 17 C29.6 12.5 30.3 9 32 9 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.7" stroke-opacity="0.62"/>
      <path d="M30.2 13 C30.9 11.7 33.1 11.7 33.8 13 L33.4 14.1 C32.7 13.4 31.3 13.4 30.6 14.1 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M6 25.4 L29.6 24.4 L34.4 24.4 L58 25.4 L58 28.2 L34.4 29.6 L29.6 29.6 L6 28.2 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M6.4 26.8 L57.6 26.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.65"/>

      <rect x="20.6" y="19.2" width="3.2" height="12" rx="1.2" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="40.2" y="19.2" width="3.2" height="12" rx="1.2" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>

      <ellipse cx="22.2" cy="18.6" rx="4.4" ry="0.95" fill="#F4F6F9" fill-opacity="0.48" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.45" stroke-opacity="0.55"/>
      <line x1="17.8" y1="18.6" x2="26.6" y2="18.6" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.85"/>
      <circle cx="22.2" cy="18.6" r="0.9" fill="${COLOR_ACCENT_DARK}"/>

      <ellipse cx="41.8" cy="18.6" rx="4.4" ry="0.95" fill="#F4F6F9" fill-opacity="0.48" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.45" stroke-opacity="0.55"/>
      <line x1="37.4" y1="18.6" x2="46.2" y2="18.6" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.85"/>
      <circle cx="41.8" cy="18.6" r="0.9" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M21.5 52.8 L42.5 52.8 L42.2 55.6 L32 56.5 L21.8 55.6 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M32 49 L32.6 56.6 L31.4 56.6 Z" fill="${COLOR_ACCENT_DARK}" fill-opacity="0.38"/>
    `,
    navPort: [5.9, 26.8],
    navStbd: [58.1, 26.8],
    strobeTail: [32, 57],
    contrails: [],
  },

  // 11. De Havilland Dash 8-400: longer slender turboprop fuselage, long forward PW150A nacelles, wide prop discs, T-tail
  'dash8-400': {
    shadowMarkup: `
      <path d="M32 4.8 C33.5 4.8 34.1 8.5 34.1 13.5 L34.1 48 C34.1 53 33.1 57 32 59.8 C30.9 57 29.9 53 29.9 48 L29.9 13.5 C29.9 8.5 30.5 4.8 32 4.8 Z"/>
      <path d="M5.2 26.2 L58.8 26.2 L58.8 29.2 L34.1 30.2 L29.9 30.2 L5.2 29.2 Z"/>
      <rect x="20.4" y="16.4" width="3.2" height="15.8" rx="1.2"/>
      <rect x="40.4" y="16.4" width="3.2" height="15.8" rx="1.2"/>
      <path d="M21.2 54.4 L42.8 54.4 L42.4 57.6 L32 58.6 L21.6 57.6 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M32 4.8 C33.5 4.8 34.1 8.5 34.1 13.5 L34.1 48 C34.1 53 33.1 57 32 59.8 C30.9 57 29.9 53 29.9 48 L29.9 13.5 C29.9 8.5 30.5 4.8 32 4.8 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.68" stroke-opacity="0.62"/>
      <line x1="32" y1="12" x2="32" y2="51" stroke="#FFFFFF" stroke-width="0.45" stroke-opacity="0.45"/>
      <path d="M30.4 9 C31 7.7 33 7.7 33.6 9 L33.2 10.1 C32.6 9.4 31.4 9.4 30.8 10.1 Z" fill="${COLOR_ACCENT_DARK}"/>

      <!-- High straight narrow-chord wing -->
      <path d="M5.2 26.4 L29.9 25.4 L34.1 25.4 L58.8 26.4 L58.8 29 L34.1 30.2 L29.9 30.2 L5.2 29 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.62" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M5.6 27.8 L58.4 27.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.52" stroke-opacity="0.65"/>

      <!-- Signature elongated PW150A turboprop nacelles -->
      <rect x="20.4" y="16.4" width="3.2" height="15.8" rx="1.2" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="40.4" y="16.4" width="3.2" height="15.8" rx="1.2" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <line x1="22" y1="17" x2="22" y2="31.5" stroke="#FFFFFF" stroke-width="0.4" stroke-opacity="0.45"/>
      <line x1="42" y1="17" x2="42" y2="31.5" stroke="#FFFFFF" stroke-width="0.4" stroke-opacity="0.45"/>

      <!-- Wide 6-blade propeller discs -->
      <ellipse cx="22" cy="15.7" rx="5.1" ry="1.05" fill="#F4F6F9" fill-opacity="0.48" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.45" stroke-opacity="0.55"/>
      <line x1="16.9" y1="15.7" x2="27.1" y2="15.7" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.9"/>
      <circle cx="22" cy="15.7" r="0.95" fill="${COLOR_ACCENT_DARK}"/>

      <ellipse cx="42" cy="15.7" rx="5.1" ry="1.05" fill="#F4F6F9" fill-opacity="0.48" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.45" stroke-opacity="0.55"/>
      <line x1="36.9" y1="15.7" x2="47.1" y2="15.7" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.9"/>
      <circle cx="42" cy="15.7" r="0.95" fill="${COLOR_ACCENT_DARK}"/>

      <!-- Swept Q400 T-tail -->
      <path d="M21.2 54.4 L42.8 54.4 L42.4 57.6 L32 58.6 L21.6 57.6 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M32 50.8 L32.6 58.8 L31.4 58.8 Z" fill="${COLOR_ACCENT_DARK}" fill-opacity="0.38"/>
    `,
    navPort: [5.1, 27.8],
    navStbd: [58.9, 27.8],
    strobeTail: [32, 60],
    contrails: [],
  },

  // 12. Concorde: supersonic ogival delta wing, needle nose, 4 paired rectangular Olympus 593 intakes
  concorde: {
    shadowMarkup: `
      <path d="M32 1.5 L33.4 13.5 L33.7 55 L32 62.5 L30.3 55 L30.6 13.5 Z"/>
      <path d="M30.4 19 C28.2 28.5 23.8 35.5 16.2 44.5 C13.5 47.7 12.5 50.6 12.4 53.8 L22 54.4 L30.4 53.8 Z"/>
      <path d="M33.6 19 C35.8 28.5 40.2 35.5 47.8 44.5 C50.5 47.7 51.5 50.6 51.6 53.8 L42 54.4 L33.6 53.8 Z"/>
      <rect x="21.4" y="45" width="6.2" height="10.4" rx="0.5"/>
      <rect x="36.4" y="45" width="6.2" height="10.4" rx="0.5"/>
    `,
    bodyMarkup: (p) => `
      <path d="M30.4 19 C28.2 28.6 23.8 35.6 16.2 44.6 C13.6 47.7 12.6 50.5 12.5 53.7 L22 54.3 L30.4 53.6 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62" stroke-linejoin="round"/>
      <path d="M33.6 19 C35.8 28.6 40.2 35.6 47.8 44.6 C50.4 47.7 51.4 50.5 51.5 53.7 L42 54.3 L33.6 53.6 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62" stroke-linejoin="round"/>
      <path d="M30.1 20.6 C27.8 29.4 23.6 36.2 16.5 44.7 C14 47.7 13.2 50 13 52.8 M33.9 20.6 C36.2 29.4 40.4 36.2 47.5 44.7 C50 47.7 50.8 50 51 52.8" fill="none" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.88"/>
      <line x1="14.2" y1="51.8" x2="29.8" y2="51.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.75"/>
      <line x1="34.2" y1="51.8" x2="49.8" y2="51.8" stroke="${COLOR_PANEL_LINE}" stroke-width="0.55" stroke-opacity="0.75"/>

      <rect x="21.4" y="45" width="2.9" height="10.4" rx="0.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.7"/>
      <rect x="24.7" y="45" width="2.9" height="10.4" rx="0.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.7"/>
      <rect x="21.6" y="45.1" width="2.5" height="1.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="24.9" y="45.1" width="2.5" height="1.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="21.8" y="54.2" width="2.1" height="1.2" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="25.1" y="54.2" width="2.1" height="1.2" fill="${COLOR_ENGINE_DARK}"/>

      <rect x="36.4" y="45" width="2.9" height="10.4" rx="0.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.7"/>
      <rect x="39.7" y="45" width="2.9" height="10.4" rx="0.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.55" stroke-opacity="0.7"/>
      <rect x="36.6" y="45.1" width="2.5" height="1.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="39.9" y="45.1" width="2.5" height="1.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="36.8" y="54.2" width="2.1" height="1.2" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="40.1" y="54.2" width="2.1" height="1.2" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M32 1.5 L33.4 13.5 L33.7 55 L32 62.5 L30.3 55 L30.6 13.5 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.65" stroke-linejoin="round"/>
      <line x1="32" y1="18" x2="32" y2="48" stroke="#FFFFFF" stroke-width="0.45" stroke-opacity="0.5"/>
      <path d="M30.9 14.5 L33.1 14.5 L33 17 L31 17 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M32 47.8 L32.65 61.5 L31.35 61.5 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.5" stroke-opacity="0.55"/>
    `,
    navPort: [12.7, 52.8],
    navStbd: [51.3, 52.8],
    strobeTail: [32, 62.5],
    contrails: [
      { x: 22.8, y: 55.6, halfWidth: 1.0, length: 48 },
      { x: 26.2, y: 55.6, halfWidth: 1.0, length: 48 },
      { x: 37.8, y: 55.6, halfWidth: 1.0, length: 48 },
      { x: 41.2, y: 55.6, halfWidth: 1.0, length: 48 },
    ],
  },

  // 13. Gulfstream G650ER: ultra-long-range business jet, aft fuselage-mounted twin engines, T-tail, blended winglets
  g650er: {
    shadowMarkup: `
      <path d="M32 6.4 C33.5 6.4 34.1 10 34.1 15 L34.1 46.5 C34.1 51.5 33.1 55.8 32 58.6 C30.9 55.8 29.9 51.5 29.9 46.5 L29.9 15 C29.9 10 30.5 6.4 32 6.4 Z"/>
      <path d="M29.9 25.2 L8.2 38.6 L8 41.2 L29.9 34.4 Z"/>
      <path d="M34.1 25.2 L55.8 38.6 L56 41.2 L34.1 34.4 Z"/>
      <rect x="26.1" y="41.4" width="3.1" height="8.2" rx="1.4"/>
      <rect x="34.8" y="41.4" width="3.1" height="8.2" rx="1.4"/>
      <path d="M31.1 52.6 L21.4 56.4 L21.7 58.3 L32 57.3 L42.3 58.3 L42.6 56.4 L32.9 52.6 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M29.9 25.2 L8.5 38.6 L8.3 41 L29.9 34.4 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34.1 25.2 L55.5 38.6 L55.7 41 L34.1 34.4 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.7 25.8 L9.1 38.7 M34.3 25.8 L54.9 38.7" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.85" stroke-opacity="0.88"/>
      <path d="M8.6 38.2 L7.5 39.8 L8 41.2 L9 40.6 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M55.4 38.2 L56.5 39.8 L56 41.2 L55 40.6 Z" fill="${COLOR_ACCENT_DARK}"/>

      <rect x="28.6" y="44.2" width="1.8" height="2" fill="#B0B8C5"/>
      <rect x="33.6" y="44.2" width="1.8" height="2" fill="#B0B8C5"/>
      <rect x="26.1" y="41.4" width="3.1" height="8.2" rx="1.4" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="26.5" y="41.6" width="2.3" height="1.5" rx="0.5" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="34.8" y="41.4" width="3.1" height="8.2" rx="1.4" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="35.2" y="41.6" width="2.3" height="1.5" rx="0.5" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M32 6.4 C33.5 6.4 34.1 10 34.1 15 L34.1 46.5 C34.1 51.5 33.1 55.8 32 58.6 C30.9 55.8 29.9 51.5 29.9 46.5 L29.9 15 C29.9 10 30.5 6.4 32 6.4 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <line x1="32" y1="13" x2="32" y2="49" stroke="#FFFFFF" stroke-width="0.45" stroke-opacity="0.45"/>
      <path d="M30.5 11 C31.1 9.8 32.9 9.8 33.5 11 L33.1 12.1 C32.5 11.4 31.5 11.4 30.9 12.1 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M31 52.6 L21.4 56.4 L21.7 58.2 L32 57.2 L42.3 58.2 L42.6 56.4 L33 52.6 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M32 49.5 L32.55 57.8 L31.45 57.8 Z" fill="${COLOR_ACCENT_DARK}" fill-opacity="0.38"/>
    `,
    navPort: [7.8, 40.2],
    navStbd: [56.2, 40.2],
    strobeTail: [32, 58.8],
    contrails: [
      { x: 27.6, y: 50, halfWidth: 1.25, length: 42 },
      { x: 36.4, y: 50, halfWidth: 1.25, length: 42 },
    ],
  },

  // 14. Cessna Citation Longitude: compact super-midsize bizjet, aft-mounted twin engines, blended winglets, T-tail
  'citation-longitude': {
    shadowMarkup: `
      <path d="M32 10.5 C33.4 10.5 34 13.8 34 18.2 L34 45 C34 49.5 33 53 32 55.6 C31 53 30 49.5 30 45 L30 18.2 C30 13.8 30.6 10.5 32 10.5 Z"/>
      <path d="M30 27 L10.8 37.8 L10.6 40.2 L30 34.4 Z"/>
      <path d="M34 27 L53.2 37.8 L53.4 40.2 L34 34.4 Z"/>
      <rect x="26.5" y="40.2" width="2.8" height="7.4" rx="1.3"/>
      <rect x="34.7" y="40.2" width="2.8" height="7.4" rx="1.3"/>
      <path d="M31.2 50.2 L22.6 53.6 L22.9 55.3 L32 54.4 L41.1 55.3 L41.4 53.6 L32.8 50.2 Z"/>
    `,
    bodyMarkup: (p) => `
      <path d="M30 27 L11.1 37.8 L10.9 40 L30 34.4 Z" fill="url(#${p}-wl)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M34 27 L52.9 37.8 L53.1 40 L34 34.4 Z" fill="url(#${p}-wr)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.58" stroke-linejoin="round"/>
      <path d="M29.8 27.6 L11.7 37.8 M34.2 27.6 L52.3 37.8" stroke="${COLOR_WING_HIGHLIGHT}" stroke-width="0.82" stroke-opacity="0.88"/>
      <path d="M11.3 37.4 L10.2 38.9 L10.6 40.2 L11.6 39.6 Z" fill="${COLOR_ACCENT_DARK}"/>
      <path d="M52.7 37.4 L53.8 38.9 L53.4 40.2 L52.4 39.6 Z" fill="${COLOR_ACCENT_DARK}"/>

      <rect x="28.7" y="42.8" width="1.7" height="1.8" fill="#B0B8C5"/>
      <rect x="33.6" y="42.8" width="1.7" height="1.8" fill="#B0B8C5"/>
      <rect x="26.5" y="40.2" width="2.8" height="7.4" rx="1.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="26.9" y="40.4" width="2" height="1.4" rx="0.45" fill="${COLOR_ENGINE_DARK}"/>
      <rect x="34.7" y="40.2" width="2.8" height="7.4" rx="1.3" fill="url(#${p}-eng)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.62"/>
      <rect x="35.1" y="40.4" width="2" height="1.4" rx="0.45" fill="${COLOR_ENGINE_DARK}"/>

      <path d="M32 10.5 C33.4 10.5 34 13.8 34 18.2 L34 45 C34 49.5 33 53 32 55.6 C31 53 30 49.5 30 45 L30 18.2 C30 13.8 30.6 10.5 32 10.5 Z" fill="url(#${p}-fus)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.65" stroke-opacity="0.62"/>
      <line x1="32" y1="16.5" x2="32" y2="47" stroke="#FFFFFF" stroke-width="0.45" stroke-opacity="0.45"/>
      <path d="M30.6 14.8 C31.1 13.7 32.9 13.7 33.4 14.8 L33 15.8 C32.5 15.1 31.5 15.1 31 15.8 Z" fill="${COLOR_ACCENT_DARK}"/>

      <path d="M31.1 50.2 L22.6 53.6 L22.9 55.3 L32 54.4 L41.1 55.3 L41.4 53.6 L32.9 50.2 Z" fill="url(#${p}-tail)" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.6" stroke-opacity="0.6" stroke-linejoin="round"/>
      <path d="M32 47.6 L32.5 54.8 L31.5 54.8 Z" fill="${COLOR_ACCENT_DARK}" fill-opacity="0.38"/>
    `,
    navPort: [10.4, 39.2],
    navStbd: [53.6, 39.2],
    strobeTail: [32, 55.8],
    contrails: [
      { x: 27.9, y: 48, halfWidth: 1.15, length: 38 },
      { x: 36.1, y: 48, halfWidth: 1.15, length: 38 },
    ],
  },
};

function getSpec(aircraftId: string): AircraftGeometrySpec {
  const normalized = aircraftId.trim().toLowerCase();
  const resolved = AIRCRAFT_ID_ALIASES[normalized] ?? normalized;
  return AIRCRAFT_SPECS[resolved] ?? AIRCRAFT_SPECS.a320neo;
}

let gradientSeq = 0;

function buildContrailMarkup(
  spec: AircraftGeometrySpec,
  gradPrefix: string
): { defs: string; paths: string } {
  if (spec.contrails.length === 0) {
    return { defs: '', paths: '' };
  }
  const defs: string[] = [];
  const paths: string[] = [];

  spec.contrails.forEach((c, i) => {
    const id = `${gradPrefix}-c${i}`;
    const yEnd = c.y + c.length;
    const flare = c.halfWidth * 1.9;
    defs.push(
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${c.x}" y1="${c.y}" x2="${c.x}" y2="${yEnd}">` +
        `<stop offset="0%" stop-color="#F1F3F6" stop-opacity="0.58"/>` +
        `<stop offset="42%" stop-color="#DCE1E8" stop-opacity="0.24"/>` +
        `<stop offset="100%" stop-color="#DCE1E8" stop-opacity="0"/>` +
      `</linearGradient>`
    );
    paths.push(
      `<polygon points="${c.x - c.halfWidth * 0.55},${c.y} ${c.x + c.halfWidth * 0.55},${c.y} ${c.x + flare},${yEnd} ${c.x - flare},${yEnd}" fill="url(#${id})"/>`
    );
  });

  return { defs: defs.join(''), paths: paths.join('') };
}

function buildMarkerInnerSvg(
  spec: AircraftGeometrySpec,
  gradPrefix: string,
  initialShadowTransform: string,
  initialShadowOpacity: string,
  initialContrailOpacity: string
): string {
  const materialDefs = buildMaterialDefs(gradPrefix);
  const { defs: contrailDefs, paths } = buildContrailMarkup(spec, gradPrefix);
  const [px, py] = spec.navPort;
  const [sx, sy] = spec.navStbd;
  const [tx, ty] = spec.strobeTail;

  return (
    `<defs>${materialDefs}${contrailDefs}</defs>` +
    `<g data-role="contrail" opacity="${initialContrailOpacity}">${paths}</g>` +
    `<g data-role="shadow" transform="${initialShadowTransform}" opacity="${initialShadowOpacity}" fill="${COLOR_SHADOW}">${spec.shadowMarkup}</g>` +
    `<g data-role="body">${spec.bodyMarkup(gradPrefix)}</g>` +
    `<g data-role="nav-lights">` +
      `<circle cx="${px}" cy="${py}" r="1.45" fill="${COLOR_NAV_PORT}" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.35" stroke-opacity="0.55"/>` +
      `<circle cx="${sx}" cy="${sy}" r="1.45" fill="${COLOR_NAV_STBD}" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.35" stroke-opacity="0.55"/>` +
      `<circle cx="${tx}" cy="${ty}" r="1.15" fill="${COLOR_STROBE_TAIL}" stroke="${COLOR_ACCENT_DARK}" stroke-width="0.35" stroke-opacity="0.55"/>` +
    `</g>`
  );
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Returns a clean standalone shaded top-down inline SVG string (nose pointing UP / 0°)
 * with zero shadow and zero contrails — ideal for AircraftSelector cards.
 */
export function getAircraftSilhouetteSvg(aircraftId: string): string {
  const spec = getSpec(aircraftId);
  const safeId = aircraftId.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'ac';
  const prefix = `ff-sil-${safeId}-${++gradientSeq}`;
  const materialDefs = buildMaterialDefs(prefix);

  return (
    `<svg xmlns="${SVG_NS}" viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">` +
    `<defs>${materialDefs}</defs>` +
    `<g data-role="body">${spec.bodyMarkup(prefix)}</g>` +
    `</svg>`
  );
}

/**
 * Builds a MapLibre GL JS marker DOM element with a metallic/matte shaded top-down
 * aircraft SVG, altitude-offset ground shadow, wingtip nav lights, and cruise contrails.
 * `update(state)` mutates ONLY cached `<g>` transform/opacity attributes.
 */
export function createAircraftMarkerDom(aircraft: Aircraft): AircraftMarkerHandle {
  const spec = getSpec(aircraft.id);
  const gradPrefix = `ff-ac-${++gradientSeq}`;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ff-aircraft-marker';
  button.setAttribute('data-aircraft-id', aircraft.id);
  button.setAttribute('aria-label', `${aircraft.name} position`);
  button.style.cssText =
    'display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;margin:0;' +
    'border:0;background:transparent;cursor:pointer;overflow:visible;line-height:0;pointer-events:auto;';

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', '44');
  svg.setAttribute('height', '44');
  svg.setAttribute('overflow', 'visible');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'display:block;overflow:visible;pointer-events:none;';
  svg.innerHTML = buildMarkerInnerSvg(spec, gradPrefix, 'translate(1.5, 2)', '0.42', '0');

  button.appendChild(svg);

  const shadowGroup = svg.querySelector('g[data-role="shadow"]') as SVGGElement | null;
  const contrailGroup = svg.querySelector('g[data-role="contrail"]') as SVGGElement | null;

  let lastShadowTransform = 'translate(1.5, 2)';
  let lastShadowOpacity = '0.42';
  let lastContrailOpacity = '0';

  const update = (state: AircraftMarkerState): void => {
    const isOnGround =
      state.phase === 'BOARDING' || state.phase === 'TAXI' || state.phase === 'ARRIVED';

    const altFrac = isOnGround ? 0 : clamp(state.altitudeFt / 36000, 0, 1);
    const sx = (1.5 + altFrac * 7.5).toFixed(2);
    const sy = (2.0 + altFrac * 9.0).toFixed(2);
    const shadowTransform = `translate(${sx}, ${sy})`;
    const shadowOpacity = (0.42 - altFrac * 0.2).toFixed(2);

    if (shadowGroup) {
      if (shadowTransform !== lastShadowTransform) {
        shadowGroup.setAttribute('transform', shadowTransform);
        lastShadowTransform = shadowTransform;
      }
      if (shadowOpacity !== lastShadowOpacity) {
        shadowGroup.setAttribute('opacity', shadowOpacity);
        lastShadowOpacity = shadowOpacity;
      }
    }

    // Contrails smoothly fade in between 22,000 ft and 30,000 ft (0 for turboprops)
    let contrailOpacity = '0';
    if (
      contrailGroup &&
      spec.contrails.length > 0 &&
      !isOnGround &&
      state.phase !== 'LANDING'
    ) {
      const cFrac = clamp((state.altitudeFt - 22000) / 8000, 0, 1);
      contrailOpacity = (cFrac * 0.85).toFixed(2);
    }

    if (contrailGroup && contrailOpacity !== lastContrailOpacity) {
      contrailGroup.setAttribute('opacity', contrailOpacity);
      lastContrailOpacity = contrailOpacity;
    }
  };

  return { element: button, update };
}
