import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { plainText, webUrl } from '../server/text.js';
import { cleanName, isSeparatorName } from '../server/iptv-names.js';
import { parseM3U } from '../server/providers.js';
import { parseXmltv } from '../server/xmltv.js';
import { matchLibrary, titleKey } from '../server/tmdb.js';
import { rewriteHls, validateRemoteUrl } from '../server/media.js';
import { srtToVtt } from '../server/opensubtitles.js';
import { cleanCaptions } from '../server/youtube-captions.js';

const time = async (run, input) => {
  let best = Infinity;
  for (let i = 0; i < 2; i++) { const start = performance.now(); await run(input()); best = Math.min(best, performance.now() - start); }
  return best;
};
// Four times the input may take ten times as long. Anything quadratic takes sixteen times and is well over the floor at these sizes.
async function growsEvenly(run, make, size) {
  const small = await time(run, () => make(size)), large = await time(run, () => make(size * 4));
  assert.ok(large < Math.max(150, small * 10), `${small.toFixed(1)} ms became ${large.toFixed(1)} ms`);
}
const cases = (name, list) => test(name, async t => { for (const [label, run, make, size = 30_000] of list) await t.test(label, () => growsEvenly(run, make, size)); });
const playlist = text => parseM3U(text, 'https://list.example/');
const marks = n => '\u0301\u0316'.repeat(n / 2);
const guide = (chunk = 65536) => text => { const bytes = Buffer.from(text); return parseXmltv(Readable.from((function* () { for (let i = 0; i < bytes.length; i += chunk) yield bytes.subarray(i, i + chunk); })())); };
const cue = '1\n00:00:01,000 --> 00:00:02,000\n';

cases('titles and descriptions are cleaned in even time', [
  ['unclosed tags', plainText, n => '<'.repeat(n)],
  ['symbols inside a name', text => cleanName(text, 'live'), n => `é${'|'.repeat(n)}é`],
  ['repeated years', text => cleanName(text, 'movie'), n => '(' + '(2020)'.repeat(n / 2)],
  ['rows of symbols', isSeparatorName, n => '#'.repeat(n) + 'x', 500],
  ['accents', titleKey, n => 'a' + marks(n)],
  ['titles that are all the same', rows => matchLibrary([], rows), n => Array.from({ length: n }, () => ({ kind: 'movie', title: 'Same' }))],
]);
cases('playlists are read in even time', [
  ['a long word in a channel line', playlist, n => '#EXTINF:-1 ' + 'a'.repeat(n)],
  ['commas before an open quote', playlist, n => '#EXTINF:-1 ' + ','.repeat(n) + '"'],
  ['accents in an address', playlist, n => `https://a${marks(n)}/`],
  ['accents in a stream address', text => { try { rewriteHls(text, 'https://list.example/', url => url); } catch {} }, n => `https://a${marks(n)}/`],
  ['open cue tags', srtToVtt, n => cue + '<'.repeat(n)],
  ['open cue styles', srtToVtt, n => cue + '{\\'.repeat(n / 2)],
]);
cases('YouTube subtitles are cleaned in even time', [
  ['open tags', text => cleanCaptions(text), n => `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${'<'.repeat(n)}`, 50_000],
  ['rolling captions with endless lines', text => cleanCaptions(text, { automatic: true }), n => `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${'a\n'.repeat(n - 1)}b\n\n00:00:02.000 --> 00:00:03.000\n${'a\n'.repeat(n)}`, 20_000],
]);
cases('guides are read in even time', [
  ['open programme tags', guide(), n => '<programme '.repeat(n / 11) + '</channel>', 60_000],
  ['programmes without an end', guide(), n => '<programme>'.repeat(n / 11) + '</channel>', 100_000],
  ['channels without an end', guide(), n => '<channel>'.repeat(n / 9) + '</programme>', 100_000],
  ['names without an end', guide(), n => `<channel id="a">${'<display-name>'.repeat(n / 14)}</channel>`, 100_000],
  ['one endless programme in small pieces', guide(256), n => '<programme ' + 'a'.repeat(n), 400_000],
]);

test('ordinary channel lines keep their title and details', () => {
  const [first, second, third] = playlist('#EXTM3U\n#EXTINF:-1 tvg-id="a" group-title="News, World",One, "Two, Three"\nhttps://tv.example/1\n#EXTINF:-1 tvg-name="Named"\nhttps://tv.example/2\n'
    + `#EXTINF:-1 tvg-logo="https://tv.example/${'l'.repeat(20_000)}.png",Long logo\nhttps://tv.example/${'p'.repeat(5000)}?token=${'t'.repeat(5000)}`);
  assert.deepEqual([first.title, first.category, first.epgId], ['One, "Two, Three"', 'News, World', 'a']);
  assert.equal(second.title, 'Named');
  assert.equal(third.title, 'Long logo');
  assert.ok(third.logo.length > 20_000 && third.url.length > 10_000);
});

test('an over-long channel line or address does not cost the rest of the playlist', () => {
  const entries = playlist(`#EXTINF:-1 tvg-id="${'x'.repeat(2_000_000)}",Long\nhttps://tv.example/1\nhttps://${'a'.repeat(600)}/\n#EXTINF:-1,Next\nhttps://tv.example/2`);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].title, 'Next');
  assert.throws(() => validateRemoteUrl(`https://${'a'.repeat(600)}/`));
});

test('an oversized guide entry is skipped and an unspaced one after a long channel list is kept', async () => {
  const now = Date.UTC(2026, 11, 8, 20), entry = (title, extra = '') => `<programme start="20261208200000" stop="20261208210000" channel="a"><title>${title}</title>${extra}</programme>`;
  const channels = Array.from({ length: 30_000 }, (_, i) => `<channel id="${i}"><display-name>C${i}</display-name></channel>`).join('');
  const read = async text => (await parseXmltv(Readable.from([...text.matchAll(/[^]{1,50000}/g)].map(part => Buffer.from(part[0]))), now)).programmes.get('a').map(x => x.title);
  assert.deepEqual(await read(`<tv>${entry('First')}${entry('Huge', `<desc>${'d'.repeat(3_000_000)}</desc>`)}${entry('Last')}</tv>`), ['First', 'Last']);
  assert.deepEqual(await read(`<tv>${channels}${entry('One')}${entry('Two')}</tv>`), ['One', 'Two']);
});

test('only an over-long host makes an address invalid', () => {
  const long = 'a'.repeat(700), base = 'http://h/x.m3u8';
  for (const path of [`${long}/seg.ts`, `/${long}/seg.ts`, `/a/${long}`, `?t=${long}`, `http://h/${long}`, `\t /${long}`, `./${long}:x`])
    assert.equal(webUrl(path, base).href, new URL(path, base).href);
  for (const value of [`data:${long}`, `data:text/plain;base64,${long}`]) assert.equal(webUrl(value, base).href, value);
  for (const host of [`//${long}`, `\\/${long}`, `///${long}/x`, `http://${long}`, `http:${long}`, `https:/${long}`, `\x01 ht\ttp:/\n/${long}`, `/\t/${long}`, `http://u@${long}/`])
    assert.throws(() => webUrl(host, base), TypeError);
  assert.equal(rewriteHls(`#EXTINF:4,\n/${long}/seg.ts`, base, url => url), `#EXTINF:4,\nhttp://h/${long}/seg.ts`);
});

test('a channel list stops at a million lines', () => {
  assert.equal(playlist('#EXTM3U\n' + 'a\n'.repeat(1_100_000)).length, 999_999);
});
