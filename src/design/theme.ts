export type ThemeChoice = 'dark' | 'light' | 'auto';
export type Theme = 'dark' | 'light';
export const THEME_KEY = 'tesplay:theme';
export const themeChoices: readonly { value: ThemeChoice; label: string }[] = [
  { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'auto', label: 'Automatic' },
];

export function readThemeChoice(storage: Pick<Storage, 'getItem'> | undefined): ThemeChoice {
  try {
    const value = storage?.getItem(THEME_KEY);
    return value === 'light' || value === 'auto' ? value : 'dark';
  } catch { return 'dark'; }
}

export function resolveTheme(choice: ThemeChoice, prefersLight: boolean): Theme {
  return choice === 'auto' ? (prefersLight ? 'light' : 'dark') : choice;
}

export const ACCENTS = ['#64D2FF', '#FF9F0A', '#30D158', '#5E5CE6', '#FFD60A', '#00C7BE', '#0A84FF'] as const;

export function profileAccent(color: string | undefined): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color ?? '')?.[1];
  if (!hex) return ACCENTS[0];
  const exact = ACCENTS.find(accent => accent.toLowerCase() === `#${hex.toLowerCase()}`);
  if (exact) return exact;
  const hue = (value: string) => {
    const [r, g, b] = [0, 2, 4].map(i => parseInt(value.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return -1;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const own = hue(hex);
  if (own < 0) return ACCENTS[0];
  const distance = (accent: string) => { const delta = Math.abs(hue(accent.slice(1)) - own); return Math.min(delta, 360 - delta); };
  return ACCENTS.reduce((best, accent) => distance(accent) < distance(best) ? accent : best);
}

export function tintFromAverage(r: number, g: number, b: number): string {
  const [rn, gn, bn] = [r, g, b].map(v => Math.min(255, Math.max(0, v)) / 255);
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min, l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === rn ? ((gn - bn) / d + 6) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return `hsl(${Math.round(h * 60)} ${Math.round(Math.min(s * 0.45, 0.28) * 100)}% 16%)`;
}
