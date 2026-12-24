export type ModalMotion = 'cover' | 'popover';

export const EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
export const EASE_PUSH = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const EASE_IO = 'cubic-bezier(0.4, 0, 0.2, 1)';
export const EASE_IN = 'cubic-bezier(0.4, 0, 1, 1)';

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const canAnimate = (el: Element) => typeof el.animate === 'function';
const fade = (el: Element, to: 0 | 1) => el.animate({ opacity: to ? [0, 1] : [1, 0] }, { duration: 200, easing: 'linear', fill: to ? 'none' : 'forwards' });

export function animateIn(el: Element, motion: ModalMotion) {
  if (!canAnimate(el)) return;
  if (reducedMotion()) { fade(el, 1); return; }
  if (motion === 'cover') el.animate({ transform: ['translateX(100%)', 'translateX(0)'] }, { duration: 370, easing: EASE_PUSH });
  else el.animate({ opacity: [0, 1], transform: ['scale(0.92)', 'scale(1)'] }, { duration: 250, easing: EASE_OUT });
}

export function animateOut(el: Element, motion: ModalMotion): Animation | null {
  if (!canAnimate(el)) return null;
  if (reducedMotion()) return fade(el, 0);
  if (motion === 'cover') return el.animate({ transform: ['translateX(0)', 'translateX(100%)'] }, { duration: 450, easing: EASE_IO, fill: 'forwards' });
  return el.animate({ opacity: [1, 0], transform: ['scale(1)', 'scale(0.96)'] }, { duration: 220, easing: EASE_IN, fill: 'forwards' });
}

export function animatePush(incoming: HTMLElement, outgoing: HTMLElement | null, direction: 'push' | 'pop'): Animation | null {
  if (!canAnimate(incoming)) return null;
  for (const el of [incoming, outgoing]) el?.getAnimations().forEach(animation => animation.cancel());
  const top = direction === 'push' ? incoming : outgoing;
  const under = direction === 'push' ? outgoing : incoming;
  if (reducedMotion()) {
    under?.animate({ opacity: direction === 'push' ? [1, 0] : [0, 1] }, { duration: 200, easing: 'linear', fill: 'forwards' });
    return top ? fade(top, direction === 'push' ? 1 : 0) : null;
  }
  const timing = { duration: direction === 'push' ? 430 : 320, easing: EASE_PUSH, fill: 'forwards' as const };
  const enter = direction === 'push';
  under?.animate({ transform: enter ? ['translateX(0)', 'translateX(-30%)'] : ['translateX(-30%)', 'translateX(0)'], opacity: enter ? [1, 0.6] : [0.6, 1] }, timing);
  return top?.animate({ transform: enter ? ['translateX(100%)', 'translateX(0)'] : ['translateX(0)', 'translateX(100%)'] }, timing) ?? null;
}

export function stageHeroAdvance(hero: HTMLElement) {
  if (reducedMotion() || !canAnimate(hero)) return;
  const art = hero.querySelector('img.hero-art');
  art?.animate({ opacity: [0, 1] }, { duration: 100, easing: 'linear' });
  art?.animate({ transform: ['scale(1.02)', 'scale(1)'] }, { duration: 550, easing: EASE_OUT });
  const copy = hero.querySelector('.copy');
  if (!copy) return;
  const [title, ...rest] = Array.from(copy.children);
  title?.animate({ opacity: [0, 1] }, { duration: 200, delay: 80, easing: 'ease-out', fill: 'backwards' });
  for (const el of [...rest, ...hero.querySelectorAll('.tp-credits')]) el.animate({ opacity: [0, 1] }, { duration: 180, delay: 430, easing: 'ease-out', fill: 'backwards' });
}
