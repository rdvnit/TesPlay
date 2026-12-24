type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type UiScaleChoice = 'auto' | number;
export const UI_SCALE_KEY = 'tesplay:ui-scale';
export const UI_SCALE_CHANGE = 'tesplay:ui-scale-change';
export const UI_SCALE_STEPS = [0.6, 0.65, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25] as const;

const local = (): Store | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

export function readUiScale(storage = local()): UiScaleChoice {
  let raw: string | null = null;
  try { raw = storage?.getItem(UI_SCALE_KEY) ?? null; } catch {}
  const value = Number(raw);
  return raw && raw !== 'auto' && UI_SCALE_STEPS.includes(value as typeof UI_SCALE_STEPS[number]) ? value : 'auto';
}

export function autoScale(userAgent = globalThis.navigator?.userAgent || '', ratio = globalThis.devicePixelRatio || 1): number {
  if (!/\b(?:Tesla|QtCarBrowser)\b/i.test(userAgent) || ratio < 1.2) return 1;
  const fit = 1 / ratio;
  return UI_SCALE_STEPS.reduce((best, step) => Math.abs(step - fit) < Math.abs(best - fit) ? step : best, 1);
}

export function effectiveScale(choice: UiScaleChoice = readUiScale()): number {
  return choice === 'auto' ? autoScale() : choice;
}

export function scaleMediaText(text: string, zoom: number): string {
  if (zoom === 1) return text;
  return text.replace(/((?:min|max)-(?:width|height)\s*:\s*)(\d+(?:\.\d+)?)px/g, (_, feature: string, px: string) => `${feature}${Math.round(Number(px) * zoom * 100) / 100}px`);
}

const originalMedia = new WeakMap<CSSMediaRule, string>();
let current = 1;

function rewriteRules(rules: CSSRuleList, zoom: number) {
  for (const rule of Array.from(rules)) {
    if (!(rule instanceof CSSMediaRule)) continue;
    if (!originalMedia.has(rule)) originalMedia.set(rule, rule.media.mediaText);
    const original = originalMedia.get(rule)!;
    if (/(?:min|max)-(?:width|height)/.test(original)) { const next = scaleMediaText(original, zoom); if (rule.media.mediaText !== next) rule.media.mediaText = next; }
    rewriteRules(rule.cssRules, zoom);
  }
}

function rewriteSheet(sheet: CSSStyleSheet, zoom: number) {
  try { rewriteRules(sheet.cssRules, zoom); } catch {}
}

export function applyUiScale(zoom = effectiveScale()) {
  const unchanged = zoom === 1 && current === 1;
  current = zoom;
  document.documentElement.style.setProperty('--ui-zoom', String(zoom));
  document.documentElement.style.zoom = zoom === 1 ? '' : String(zoom);
  document.documentElement.dataset.uiScale = String(zoom);
  if (!unchanged) for (const sheet of Array.from(document.styleSheets)) rewriteSheet(sheet, zoom);
}

function scaleNode(node: Node) {
  if (node instanceof HTMLStyleElement && node.sheet) rewriteSheet(node.sheet, current);
  if (!(node instanceof HTMLLinkElement) || node.rel !== 'stylesheet') return;
  if (node.sheet) rewriteSheet(node.sheet, current);
  node.addEventListener('load', () => { if (node.sheet) rewriteSheet(node.sheet, current); }, { once: true });
}

export function initUiScale() {
  applyUiScale();
  document.head.querySelectorAll('link[rel=stylesheet]').forEach(link => { if (!(link as HTMLLinkElement).sheet) scaleNode(link); });
  new MutationObserver(records => {
    for (const record of records) record.addedNodes.forEach(scaleNode);
  }).observe(document.head, { childList: true });
  const nativeMatchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query: string) => nativeMatchMedia(scaleMediaText(query, current));
}

export function writeUiScale(choice: UiScaleChoice, storage = local()) {
  try { if (choice === 'auto') storage?.removeItem(UI_SCALE_KEY); else storage?.setItem(UI_SCALE_KEY, String(choice)); } catch {}
  applyUiScale(effectiveScale(choice));
  try { window.dispatchEvent(new Event(UI_SCALE_CHANGE)); } catch {}
}
