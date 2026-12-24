import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = path => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText).toString('base64');
const display = await import(source('../src/subtitle-display.ts'));

test('subtitle timing moves in clean steps and stays within a minute', () => {
  assert.equal(display.clampSubtitleDelay(0.1 + 0.2), 0.3);
  assert.equal(display.clampSubtitleDelay(90), 60);
  assert.equal(display.clampSubtitleDelay(NaN), 0);
  assert.equal(display.subtitleDelayLabel(0), 'In sync');
  assert.equal(display.subtitleDelayLabel(1.5), '1.5 s later');
  assert.equal(display.subtitleDelayLabel(-0.5), '0.5 s earlier');
});

test('subtitles without a background get an outline', () => {
  const style = display.subtitleStyle({ subtitleSize: 150, subtitleColor: 'yellow', subtitleBackground: 'none' });
  assert.equal(style['--caption-scale'], '1.5');
  assert.equal(style['--caption-background'], 'transparent');
  assert.match(style['--caption-shadow'], /#000/);
});
