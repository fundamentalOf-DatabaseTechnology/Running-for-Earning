/**
 * Heatmap colour ramp and intensity helpers.
 *
 * A data-visualisation palette, like a chart series, so it lives here rather than
 * in the theme tokens: the meaning of a colour must not change between light and
 * dark mode, or the legend would mean different things on different phones.
 *
 * The ramp is **continuous** (interpolated), not a handful of buckets. Banded
 * colours make overlapping areas read as separate rings; a smooth ramp is what
 * makes a density surface look like weather rather than a pie chart.
 */
export const HEATMAP_RAMP = [
  { at: 0, color: '#ffd166' }, // soft amber: a few runners pass here
  { at: 0.45, color: '#ff9f1c' },
  { at: 0.75, color: '#f4622d' },
  { at: 1, color: '#d7263d' } // deep red: the popular routes
] as const;

/** Lowest and highest `point_count` across the cells, for normalising. */
export function heatmapRange(counts: number[]): { min: number; max: number } {
  if (counts.length === 0) return { min: 0, max: 0 };
  return { min: Math.min(...counts), max: Math.max(...counts) };
}

/** 0..1 for a cell, where 0 is the quietest cell and 1 the busiest. */
export function heatmapWeight(count: number, min: number, max: number): number {
  if (!(max > min)) return 1;
  return Math.min(1, Math.max(0, (count - min) / (max - min)));
}

const hexToRgb = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16)
];

const RAMP_RGB = HEATMAP_RAMP.map((stop) => ({
  at: stop.at,
  rgb: hexToRgb(stop.color)
}));

/** The ramp colour at a 0..1 position, interpolated between stops. */
export function heatmapRgbAt(weight: number): [number, number, number] {
  const clamped = Math.min(1, Math.max(0, weight));

  for (let i = 1; i < RAMP_RGB.length; i += 1) {
    const previous = RAMP_RGB[i - 1];
    const next = RAMP_RGB[i];

    if (clamped <= next.at) {
      const span = next.at - previous.at || 1;
      const t = (clamped - previous.at) / span;
      return [
        Math.round(previous.rgb[0] + (next.rgb[0] - previous.rgb[0]) * t),
        Math.round(previous.rgb[1] + (next.rgb[1] - previous.rgb[1]) * t),
        Math.round(previous.rgb[2] + (next.rgb[2] - previous.rgb[2]) * t)
      ];
    }
  }

  return RAMP_RGB[RAMP_RGB.length - 1].rgb;
}

export function heatmapColourAt(weight: number): string {
  const [r, g, b] = heatmapRgbAt(weight);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * The ramp colour with an explicit alpha.
 *
 * Alpha goes in the colour rather than `style.opacity`: opacity on a map overlay
 * is not honoured consistently by the native providers, while `rgba()` is.
 */
export function heatmapFillAt(weight: number, alpha: number): string {
  const [r, g, b] = heatmapRgbAt(weight);
  return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha)).toFixed(3)})`;
}

const toHex = (value: number) => value.toString(16).padStart(2, '0');

/** `#rrggbb` at a 0..1 position — for SVG gradient stops. */
export function heatmapHexAt(weight: number): string {
  const [r, g, b] = heatmapRgbAt(weight);
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
