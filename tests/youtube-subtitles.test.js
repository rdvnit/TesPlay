import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import express from 'express';
import { registerProviderRoutes } from '../server/providers.js';
import { createMediaService } from '../server/media.js';
import { chooseYouTubeSubtitles, createYouTubeResolver, youtubeOptions } from '../server/youtube.js';
import { cleanCaptions } from '../server/youtube-captions.js';
import { preferredSubtitleTrack } from '../src/player-preferences.ts';
import { parseSubtitles } from '../vendor/tesplayer/packages/player/dist/index.js';

const id = 'eRsGyueVLvQ';
const formats = (query, name) => ['json3', 'srv3', 'vtt'].map((ext) => ({ ext, name, url: `https://www.youtube.com/api/timedtext?v=${id}&${query}&fmt=${ext}`, impersonate: true }));
const caption = (query, name) => formats(query, name).at(-1);
const automatic = {
  'en-orig': caption('kind=asr&lang=en', 'English (Original)'), en: caption('kind=asr&lang=en', 'English'),
  nl: caption('kind=asr&lang=en&tlang=nl', 'Dutch'), pt: caption('kind=asr&lang=en&tlang=pt', 'Portuguese'),
  'pt-PT': caption('kind=asr&lang=en&tlang=pt-PT', 'Portuguese (Portugal)'), iw: caption('kind=asr&lang=en&tlang=iw', 'Hebrew'),
};
const human = { af: formats('lang=af', 'Afrikaans'), 'en-eEY6OEpapPo': formats('lang=en&name=cc', 'English - CC'), de: formats('lang=de', 'German'),
  live_chat: [{ ext: 'json', url: 'https://www.youtube.com/watch', protocol: 'youtube_live_chat' }] };
const summary = (tracks) => tracks.map((track) => `${track.id}|${track.label}|${track.language}|${track.automatic}`);

test('human tracks come first, then the spoken language and one translation for the viewer', () => {
  const tracks = chooseYouTubeSubtitles({ subtitles: human, automatic, language: 'en-US' }, { subtitleLanguage: 'nl', headers: { 'User-Agent': 'agent', Cookie: 'private' } });
  assert.deepEqual(summary(tracks), [
    'youtube-en-eEY6OEpapPo|English - CC|en|false', 'youtube-af|Afrikaans|af|false', 'youtube-de|German|de|false',
    'youtube-auto-en|English (automatic)|en|true', 'youtube-translated-nl|Dutch (automatic translation)|nl|true',
  ]);
  assert.ok(tracks.every((track) => track.url.endsWith('fmt=vtt')));
  assert.deepEqual(tracks[0].headers, { 'User-Agent': 'agent' });
  assert.equal(preferredSubtitleTrack(tracks, { subtitlesEnabled: true, subtitleLanguage: 'en' }).id, 'youtube-en-eEY6OEpapPo');
  assert.equal(preferredSubtitleTrack(tracks, { subtitlesEnabled: true, subtitleLanguage: 'nl' }).id, 'youtube-translated-nl');
  assert.equal(preferredSubtitleTrack(tracks, { subtitlesEnabled: true, subtitleLanguage: null }).id, 'youtube-en-eEY6OEpapPo');
  assert.equal(preferredSubtitleTrack(tracks, { subtitlesEnabled: false, subtitleLanguage: 'nl' }), undefined);
});

test('no translation when a human track or the spoken language already covers the viewer', () => {
  const last = (subtitleLanguage, source = { subtitles: human, automatic, language: 'en' }) => chooseYouTubeSubtitles(source, { subtitleLanguage }).at(-1).id;
  assert.equal(last('de'), 'youtube-auto-en');
  assert.equal(last('eng'), 'youtube-auto-en');
  assert.equal(last('dut'), 'youtube-translated-nl');
  assert.equal(last('pt'), 'youtube-translated-pt');
  assert.equal(last('pt-PT'), 'youtube-translated-pt-PT');
  assert.equal(last('he'), 'youtube-translated-iw');
  assert.equal(last('ja'), 'youtube-auto-en');
  const { 'en-orig': _original, ...unmarked } = automatic;
  assert.equal(last(undefined, { automatic: unmarked, language: 'en' }), 'youtube-auto-en');
  assert.deepEqual(chooseYouTubeSubtitles({ automatic: { nl: automatic.nl }, language: 'nl' }), [], 'a translation is not passed off as the spoken language');
});

test('the list stays short, keeps the automatic tracks and survives odd metadata', () => {
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`x${String.fromCharCode(97 + i % 26)}${String.fromCharCode(97 + Math.floor(i / 26))}`, formats('v=1', `Track ${i}`)]));
  const tracks = chooseYouTubeSubtitles({ subtitles: { ...many, de: formats('lang=de', 'German') }, automatic, language: 'en' }, { subtitleLanguage: 'de' });
  assert.equal(tracks.length, 29);
  assert.equal(tracks[0].id, 'youtube-de');
  assert.equal(tracks.at(-1).id, 'youtube-auto-en');
  for (const value of [undefined, null, 'NA', [], 4]) assert.deepEqual(chooseYouTubeSubtitles({ subtitles: value, automatic: value }), []);
  assert.deepEqual(chooseYouTubeSubtitles({ subtitles: { en: null, de: [null, { ext: 'vtt' }], fr: [{ ext: 'srv3', url: 'https://www.youtube.com/a' }] } }), []);
  for (const url of ['http://www.youtube.com/a', 'https://youtube.com.evil.example/a', 'https://127.0.0.1/a', 'file:///etc/passwd', 'nonsense'])
    assert.deepEqual(chooseYouTubeSubtitles({ subtitles: { en: [{ ext: 'vtt', url }] } }), []);
});

const stream = { id, url: 'https://test.googlevideo.com/video', vcodec: 'avc1', acodec: 'mp4a', protocol: 'https', language: 'en', height: 720, http_headers: { 'User-Agent': 'yt' } };
const local = (compact, seen) => createYouTubeResolver({ enabled: true, resolverUrl: '', run: async (_binary, args) => { seen?.push(args); return { stdout: JSON.stringify(compact) }; } });

test('yt-dlp prints human tracks and one format per automatic language', async () => {
  const seen = [];
  const resolved = await local({ info: stream, formats: [stream], subtitles: human, automatic }, seen)(id, undefined, { subtitleLanguage: 'nl' });
  assert.equal(resolved.subtitles.length, 5);
  assert.deepEqual(resolved.subtitles[0].headers, { 'User-Agent': 'yt' });
  const args = seen[0];
  assert.ok(args[args.indexOf('--print') + 1].includes('"subtitles":%(subtitles|null)j,"automatic":%(requested_subtitles|null)j'));
  assert.equal(args[args.indexOf('--sub-format') + 1], 'vtt');
  assert.equal(args[args.indexOf('--extractor-args') + 1], 'youtube:skip=translated_subs');
  assert.equal(args[args.indexOf('-f') + 1], 'bv*+ba/b');
  assert.deepEqual((await local({ info: stream, formats: [stream], subtitles: null, automatic: null })(id)).subtitles, []);
  assert.deepEqual((await local({ info: { ...stream, is_live: true }, formats: [stream], subtitles: human, automatic })(id)).subtitles, []);
});

test('the resolver container carries subtitles, is checked again, and may be older or newer than the app', async (t) => {
  let answer, asked;
  const server = http.createServer((req, res) => { asked = req.url; res.end(JSON.stringify(answer)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const remote = createYouTubeResolver({ resolverUrl: `http://127.0.0.1:${server.address().port}` });
  answer = JSON.parse(JSON.stringify(await local({ info: stream, formats: [stream], subtitles: human, automatic })(id, undefined, { subtitleLanguage: 'nl' })));
  const good = answer.subtitles;
  const resolved = await remote(id, undefined, { subtitleLanguage: 'nl' });
  assert.equal(new URL(asked, 'http://x').searchParams.get('subtitleLanguage'), 'nl');
  assert.deepEqual(resolved.subtitles, good);
  answer.subtitles = [{ ...good[0], url: 'https://evil.example/a' }, { ...good[1], id: '../x' }, { ...good[2], language: 'not a language' }, good[3], good[3], { ...good[4], label: 7 }, null];
  assert.deepEqual((await remote(id)).subtitles, [good[3]]);
  assert.equal(new URL(asked, 'http://x').searchParams.has('subtitleLanguage'), false);
  answer.subtitles = 'broken';
  assert.deepEqual((await remote(id)).subtitles, []);
  delete answer.subtitles;
  const old = await remote(id, undefined, { subtitleLanguage: 'nl' });
  assert.deepEqual(old.subtitles, []);
  assert.equal(old.video.url, stream.url);
  assert.equal(youtubeOptions({ subtitleLanguage: 'pt-BR' }).subtitleLanguage, 'pt-BR');
  for (const subtitleLanguage of ['.*', 'nl,all', 'x'.repeat(40), ['nl']]) assert.throws(() => youtubeOptions({ subtitleLanguage }), { status: 400 });
});

const rolling = `WEBVTT
Kind: captions
Language: en

00:00:00.160 --> 00:00:02.389 align:start position:0%
 
hello<00:00:00.400><c> and</c><00:00:00.640><c> welcome</c><00:00:01.040><c> back</c>

00:00:02.389 --> 00:00:02.399 align:start position:0%
hello and welcome back
 

00:00:02.399 --> 00:00:04.630 align:start position:0%
hello and welcome back
to<00:00:02.560><c> the</c><00:00:02.720><c> show</c>

00:00:04.630 --> 00:00:04.640 align:start position:0%
to the show
 

00:00:04.640 --> 00:00:06.000 align:start position:0%
to the show
to the show

00:00:09.000 --> 00:00:11.000 align:start position:0%
 
[Music]

00:00:20.000 --> 00:00:21.000 align:start position:0%
 
[Music]
`;
const spoken = (text) => parseSubtitles(text, 'webvtt').map((cue) => [cue.startSeconds, cue.endSeconds, cue.text]);

test('rolling automatic captions become single clean lines the player accepts', () => {
  assert.deepEqual(spoken(cleanCaptions(rolling, { automatic: true })), [
    [0.16, 2.399, 'hello and welcome back'], [2.399, 4.64, 'to the show'], [4.64, 6, 'to the show'], [9, 11, '[Music]'], [20, 21, '[Music]'],
  ]);
  const overlapping = 'WEBVTT\n\n00:00:01.000 --> 00:00:05.000\nhallo en welkom\n\n00:00:03.000 --> 00:00:07.000\nbij de show\n';
  assert.deepEqual(spoken(cleanCaptions(overlapping, { automatic: true })), [[1, 3, 'hallo en welkom'], [3, 7, 'bij de show']]);
});

test('human captions keep their lines and overlaps but lose tags, positions and unusable cues', () => {
  const text = '\uFEFFWEBVTT\r\n\r\nSTYLE\r\n::cue { color: red }\r\n\r\n1\r\n00:00:01.000 --> 00:00:04.000 position:10%,start odd\r\n<c.yellow>- Hi &amp; bye</c>\r\n<i>- It&#39;s</i>\r\n\r\n00:00:02.000 --> 00:00:03.000\r\nover\r\n\r\n00:00:05.000 --> 00:00:05.000\r\nzero\r\n\r\n00:00:06.000 --> 00:00:07.000\r\n\u200b\r\n\r\n01:00:08.000 --> 01:00:09.500\r\nlate';
  assert.deepEqual(spoken(cleanCaptions(text)), [[1, 4, "- Hi & bye\n- It's"], [2, 3, 'over'], [3608, 3609.5, 'late']]);
  assert.throws(() => cleanCaptions(''));
  assert.throws(() => cleanCaptions('<html>'));
  const long = Array.from({ length: 11000 }, (_, i) => `${String(Math.floor(i / 3600)).padStart(2, '0')}:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000 --> 09:00:00.000\nline ${i}`);
  assert.equal(spoken(cleanCaptions(`WEBVTT\n\n${long.join('\n\n')}`)).length, 10000);
});

async function mediaApp(t, answers) {
  const seen = [], ctx = { getProfileId: () => 'p1', getConnection: () => null };
  const media = createMediaService(ctx, { requestRemote: async (url, options) => {
    seen.push(options);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return Object.assign(Readable.from([Buffer.from(next.body || '')]), { statusCode: next.status || 200, headers: {}, finalUrl: url });
  } });
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 'owner' }; next(); });
  app.get('/make', (req, res) => res.send(media.register(req, null, { url: 'https://www.youtube.com/api/timedtext?fmt=vtt', headers: { 'User-Agent': 'yt' }, kind: 'subtitle', captions: 'automatic' })));
  app.get('/api/media/:token', media.handler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const link = async () => base + await (await fetch(`${base}/make`)).text();
  return { seen, link };
}

test('captions are cleaned once and kept, and a refusal never fails the player', async (t) => {
  const { seen, link } = await mediaApp(t, [{ body: rolling }, { status: 429 }, { body: '' }, new Error('offline')]);
  const good = await link();
  for (let i = 0; i < 3; i++) {
    const response = await fetch(good);
    assert.match(response.headers.get('content-type'), /text\/vtt/);
    assert.equal(response.headers.get('x-tesplay-captions'), null);
    assert.equal(spoken(await response.text()).length, 5);
  }
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].headers, { 'User-Agent': 'yt' });
  for (let i = 0; i < 3; i++) {
    const url = await link();
    for (let again = 0; again < 2; again++) {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('x-tesplay-captions'), 'unavailable');
      assert.deepEqual(spoken(await response.text()), []);
    }
  }
  assert.equal(seen.length, 4);
});

test('playback lists subtitles without upstream addresses and asks in the profile language', async (t) => {
  const received = [];
  const app = express();
  app.use((req, _res, next) => { req.user = { id: 'owner' }; req.session = { id: 'session' }; next(); });
  registerProviderRoutes(app, { getProfileId: () => 'p1', getConnection: () => null, saveConnection: () => {}, playerPreferences: () => ({ subtitleLanguage: 'nl' }) },
    { resolveYouTube: async (_id, _signal, options) => {
      received.push(options.subtitleLanguage);
      return { video: { url: stream.url, headers: {} }, audio: null, isLive: false,
        ...(received.length === 1 ? { subtitles: chooseYouTubeSubtitles({ subtitles: human, automatic, language: 'en' }, { subtitleLanguage: 'nl' }) } : {}) };
    } });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = async (query = '') => (await fetch(`http://127.0.0.1:${server.address().port}/api/youtube/resolve/${id}${query}`)).json();
  const playback = await get();
  assert.equal(playback.subtitles.length, 5);
  assert.deepEqual(Object.keys(playback.subtitles[0]).sort(), ['id', 'label', 'language', 'url']);
  assert.ok(playback.subtitles.every((track) => /^\/api\/media\/m_/.test(track.url)));
  assert.ok(!JSON.stringify(playback).includes('timedtext'));
  assert.deepEqual((await get('?subtitleLanguage=de')).subtitles, []);
  assert.deepEqual(received, ['nl', 'de']);
});
