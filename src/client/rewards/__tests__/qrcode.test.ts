import { describe, expect, it } from 'vitest';
import { encodeText, toSvgPath } from '../qrcode';

/**
 * KAN-7 D4 unit tests for the vendored QR encoder (src/client/rewards/
 * qrcode.ts, based on Nayuki's MIT QR Code generator library). The wallet
 * QR payload is the voucher_code (e.g. "RUN-AJR-9042").
 */

describe('encodeText', () => {
  it('encodes a voucher code into a deterministic version-1 matrix', () => {
    const a = encodeText('RUN-AJR-9042');
    const b = encodeText('RUN-AJR-9042');

    // Version 1 → 21x21 modules.
    expect(a).toHaveLength(21);
    for (const row of a) expect(row).toHaveLength(21);
    expect(a).toEqual(b); // deterministic

    // Finder pattern structure, top-left 7x7: dark border ring + 3x3 core.
    expect(a[0][0]).toBe(true);
    expect(a[1][1]).toBe(false);
    expect(a[2][2]).toBe(true);
    // White separator below/right of the finder (row 7, cols 0..7).
    for (let x = 0; x <= 7; x += 1) expect(a[7][x]).toBe(false);
  });

  it('round-trips the dimension math for versions 1-4 (byte mode)', () => {
    // Byte-mode payloads (non-alphanumeric chars force byte segments);
    // capacity boundaries at EC level M: v1=14, v2=26, v3=42, v4=62 bytes.
    const cases: Array<[number, number]> = [
      [12, 21], // v1
      [20, 25], // v2
      [30, 29], // v3
      [50, 33], // v4
    ];
    for (const [len, expectedSize] of cases) {
      const matrix = encodeText('a!b#c'.repeat(Math.ceil(len / 5)).slice(0, len));
      expect(matrix).toHaveLength(expectedSize);
      for (const row of matrix) expect(row).toHaveLength(expectedSize);
    }
  });

  it('throws on an empty payload', () => {
    expect(() => encodeText('')).toThrow();
  });
});

describe('toSvgPath', () => {
  it('emits one unit-square subpath per dark module', () => {
    const matrix = encodeText('RUN-AJR-9042');
    const path = toSvgPath(matrix);
    const darkModules = matrix.flat().filter(Boolean).length;

    expect(path.split('M').length - 1).toBe(darkModules);
    // Module (0,0) is dark (finder corner) → path starts at the origin.
    expect(path.startsWith('M0,0h1v1h-1z')).toBe(true);
    // Every subpath is a closed unit square.
    for (const sub of path.split(/(?=M)/)) {
      expect(sub).toMatch(/^M\d+,\d+h1v1h-1z$/);
    }
  });
});
