export type ThemeMode = 'light' | 'dark';

export type ThemeColors = {
  background: string;
  card: string;
  cardMuted: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  danger: string;
  dangerSoft: string;
  /** Run-validation states: pending/processing, settled positively, settled negatively. */
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  shadow: string;
  /** Translucent surfaces: gradient stops + hairline border for "glass" cards. */
  glassFrom: string;
  glassTo: string;
  glassBorder: string;
};

export const lightColors: ThemeColors = {
  background: '#f4f7fb',
  card: '#ffffff',
  cardMuted: '#f7f9fc',
  text: '#182133',
  muted: '#6b7a90',
  border: '#e3e9f2',
  accent: '#4f7df9',
  accentSoft: '#eaf1ff',
  onAccent: '#ffffff',
  danger: '#d9534f',
  dangerSoft: '#fdecec',
  success: '#1f9d55',
  successSoft: '#e6f7ee',
  warning: '#b7791f',
  warningSoft: '#fdf6e3',
  shadow: '#1b2a4a',
  glassFrom: 'rgba(255, 255, 255, 0.96)',
  glassTo: 'rgba(228, 238, 253, 0.88)',
  glassBorder: 'rgba(79, 125, 249, 0.16)',
};

export const darkColors: ThemeColors = {
  background: '#0f1522',
  card: '#182031',
  cardMuted: '#141b29',
  text: '#f2f6fd',
  muted: '#93a2ba',
  border: '#26324a',
  accent: '#7aa2ff',
  accentSoft: '#1e2b45',
  onAccent: '#0f1522',
  danger: '#ff8a85',
  dangerSoft: '#3a1f24',
  success: '#5ddc9a',
  successSoft: '#15301f',
  warning: '#f5c86b',
  warningSoft: '#33280f',
  shadow: '#000000',
  glassFrom: 'rgba(56, 74, 108, 0.62)',
  glassTo: 'rgba(22, 30, 46, 0.86)',
  glassBorder: 'rgba(140, 170, 230, 0.22)',
};

export function getColors(mode: ThemeMode): ThemeColors {
  return mode === 'dark' ? darkColors : lightColors;
}
