import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readBytes, subtitleToVtt } from '../server/media.js';
import { repairGarbledText, subtitleFileLanguage, subtitleText } from '../shared/subtitle-text.js';

const srt = line => `1\n00:00:01,000 --> 00:00:03,000\n${line}\n`;
const encode = (text, encoding) => {
  const table = new Map(), decoder = new TextDecoder(encoding);
  for (let byte = 0; byte < 256; byte++) table.set(decoder.decode(Uint8Array.of(byte)), byte);
  return Uint8Array.from(text, char => { assert.ok(table.has(char), `${char} is missing from ${encoding}`); return table.get(char); });
};
const turkish = srt('Şu ağaç çok güzel, değil mi? İyi ışıklar, öğretmenim.');

test('a damaged subtitle is read about as fast as a normal one', () => {
  const time = byte => { const start = performance.now(); subtitleText(Buffer.alloc(1024 * 1024, byte), 'pl'); return performance.now() - start; };
  time(65);
  const plain = time(65), damaged = time(0xe9);
  assert.ok(damaged < Math.max(500, plain * 15), `${plain.toFixed(0)} ms became ${damaged.toFixed(0)} ms`);
});

test('letters that only look garbled are left alone', () => {
  const as = (...bytes) => String.fromCharCode(...bytes);
  for (const wrong of [as(0xe0, 0x80, 0x80), as(0xed, 0xa0, 0x80), as(0xf0, 0x80, 0x80, 0x80), as(0xf4, 0x90, 0x80, 0x80), as(0xc3, 0x28), as(0xe2, 0x82)])
    assert.equal(repairGarbledText(`${wrong} ${wrong}`), `${wrong} ${wrong}`);
  assert.equal(repairGarbledText(as(0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80)), 'é€😀');
});

test('UTF-8 and UTF-16 subtitles stay as they are, with or without a byte order mark', () => {
  assert.equal(subtitleText(Buffer.from(turkish)), turkish);
  assert.equal(subtitleText(Buffer.from('\ufeff' + turkish)), turkish);
  assert.equal(subtitleText(Buffer.from('\ufeff' + turkish, 'utf16le')), turkish);
  assert.equal(subtitleText(Buffer.from(turkish, 'utf16le')), turkish);
  assert.equal(subtitleText(Buffer.from('\ufeff' + turkish, 'utf16le').swap16()), turkish);
  assert.equal(subtitleText(new Uint8Array(Buffer.from(turkish)).buffer), turkish);
  assert.equal(subtitleText(new Uint8Array()), '');
});

test('older Turkish files are read correctly with, without and despite a language', () => {
  for (const language of ['tr', 'tur', 'Turkish', 'tr-TR', '', undefined, 'und', 'en', 'he'])
    assert.equal(subtitleText(encode(turkish, 'windows-1254'), language), turkish);
});

test('older Western European files are read correctly', () => {
  const text = srt('Één café, “twee” coördinaten… Où ça? Größe, señor €5');
  for (const language of ['nl', 'fr', 'de', '', undefined]) assert.equal(subtitleText(encode(text, 'windows-1252'), language), text);
  const icelandic = srt('Það er þú');
  assert.equal(subtitleText(encode(icelandic, 'windows-1252'), 'is'), icelandic);
});

test('older Central European files follow the subtitle language', () => {
  const text = srt('Zażółć gęślą jaźń');
  assert.equal(subtitleText(encode(text, 'windows-1250'), 'pol'), text);
});

test('other scripts are recognised without a language', () => {
  for (const [encoding, line] of [
    ['windows-1251', 'Привет, как у тебя сегодня дела? Всё хорошо.'],
    ['windows-1253', 'Καλημέρα, τι κάνεις σήμερα; Όλα καλά.'],
    ['windows-1255', 'שלום, מה שלומך היום? הכל בסדר.'],
    ['windows-1256', 'مرحبا، كيف حالك اليوم؟ كل شيء على ما يرام.'],
  ]) assert.equal(subtitleText(encode(srt(line), encoding)), srt(line));
});

test('a UTF-8 file with one broken byte keeps its other letters', () => {
  const text = srt('Şu ağaç çok güzel, değil mi? İyi ışıklar, öğretmenim.');
  const bytes = Buffer.concat([Buffer.from(text), Buffer.from([0xff])]);
  assert.equal(subtitleText(bytes), text + '\ufffd');
});

test('text garbled once or twice is repaired and genuine text is left alone', () => {
  const garble = text => new TextDecoder('windows-1252').decode(Buffer.from(text));
  assert.equal(repairGarbledText(garble(turkish)), turkish);
  assert.equal(repairGarbledText(garble(garble(turkish))), turkish);
  for (const text of ['Weiß… “Größe” wäre schön', 'À bientôt, garçon', turkish]) assert.equal(repairGarbledText(text), text);
});

test('an uploaded file can name its language', () => {
  assert.equal(subtitleFileLanguage('Film.2024.tr.srt'), 'tr');
  assert.equal(subtitleFileLanguage('Film_Polish.VTT'), 'polish');
  assert.equal(subtitleFileLanguage('Film 2024.srt'), '');
});

test('a provider file split in the middle of a letter becomes UTF-8 WebVTT', async () => {
  const wrap = async bytes => subtitleToVtt(subtitleText(await readBytes(Readable.from([bytes.subarray(0, 39), bytes.subarray(39)])), 'tur'));
  const expected = 'WEBVTT\n\n' + turkish.replaceAll(',000', '.000');
  assert.equal(await wrap(Buffer.from(turkish)), expected);
  assert.equal(await wrap(Buffer.from(encode(turkish, 'windows-1254'))), expected);
});
