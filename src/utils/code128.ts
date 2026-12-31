/**
 * Pure TypeScript ISO/IEC 15417 Code 128 (Subset B) barcode encoder.
 * Zero external dependencies. Outputs crisp module-aligned SVG bar rects
 * with mandatory 10-module left and right quiet zones.
 */

export const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312',
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222',
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131',
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321',
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121',
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224',
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114',
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112',
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113',
  '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412',
  '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;
const QUIET_ZONE_MODULES = 10;

export interface Code128Rect {
  x: number;
  width: number;
}

export interface Code128Result {
  text: string;
  codes: number[];
  checksum: number;
  rects: Code128Rect[];
  totalModules: number;
}

/**
 * Sanitizes input to printable ASCII (32–126), replacing unsupported chars with space.
 */
export function sanitizeCode128BText(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    out += code >= 32 && code <= 126 ? input[i] : ' ';
  }
  return out;
}

/**
 * Encodes a string into ISO/IEC 15417 Code 128 Subset B bar geometry.
 */
export function encodeCode128B(input: string): Code128Result {
  const text = sanitizeCode128BText(input);
  const codes: number[] = [START_CODE_B];
  let weightedSum = START_CODE_B;

  for (let i = 0; i < text.length; i++) {
    const val = text.charCodeAt(i) - 32;
    codes.push(val);
    weightedSum += val * (i + 1);
  }

  const checksum = weightedSum % 103;
  codes.push(checksum, STOP_CODE);

  const rects: Code128Rect[] = [];
  let cursor = QUIET_ZONE_MODULES;

  for (let c = 0; c < codes.length; c++) {
    const pattern = CODE128_PATTERNS[codes[c]];
    for (let j = 0; j < pattern.length; j++) {
      const width = pattern.charCodeAt(j) - 48;
      // Even indices (0, 2, 4, 6) are bars; odd indices (1, 3, 5) are spaces
      if ((j & 1) === 0) {
        rects.push({ x: cursor, width });
      }
      cursor += width;
    }
  }

  return {
    text,
    codes,
    checksum,
    rects,
    totalModules: cursor + QUIET_ZONE_MODULES,
  };
}
