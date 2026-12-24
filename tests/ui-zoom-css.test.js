import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { preprocessCSS, resolveConfig } from 'vite';

test('viewport units follow the screen size setting without changing media queries', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const config = await resolveConfig({ root, logLevel: 'silent' }, 'build');
  const { code } = await preprocessCSS('@media (max-width: 900px) { .a { height: calc(100dvh - 24px); --h: clamp(1px, 9.5vh, 2px); width: 12px } }', `${root}/x.css`, config);
  assert.match(code, /@media \(max-width: 900px\)/);
  assert.match(code, /height: calc\(calc\(100dvh \/ var\(--ui-zoom, 1\)\) - 24px\)/);
  assert.match(code, /--h: clamp\(1px, calc\(9\.5vh \/ var\(--ui-zoom, 1\)\), 2px\)/);
  assert.match(code, /width: 12px/);
});
