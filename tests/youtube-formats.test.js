import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseYouTubeFormats, createYouTubeResolver, youtubeCeiling, youtubeOptions, youtubeSize } from '../server/youtube.js';
const id = 'eRsGyueVLvQ';
const formats = JSON.parse(readFileSync(new URL('./fixtures/youtube-formats.json', import.meta.url), 'utf8'));
const https = formats.filter((f) => f.protocol === 'https');
const row = (format_id, fields) => ({ format_id, url: `https://rr1---sn-test.googlevideo.com/videoplayback?itag=${format_id}`, protocol: 'https', ...fields });

test('a car screen gets 720p H.264 by default, the original soundtrack and HLS kept together', () => {
  const chosen = chooseYouTubeFormats(formats);
  assert.equal(chosen.video.format_id, '232', 'HLS 720p H.264, not VP9 609 or AV1 398');
  assert.equal(chosen.audio.format_id, '234-23', 'the 128k original, not the Spanish dub or the 48k copy');
  assert.deepEqual(chosen.picture, { height: 720, fps: 24, codec: 'avc1' });
  assert.deepEqual(chosen.sizes.map((size) => size.height), [1080, 720, 480, 360, 240, 144]);
  assert.ok(chosen.sizes.every((size) => size.fps === 24));
  assert.equal(chooseYouTubeFormats(formats, { maxHeight: 1080 }).video.format_id, '270');
  assert.equal(chooseYouTubeFormats(formats, { maxHeight: 480 }).video.format_id, '231');
});

test('the plain original soundtrack beats dubs and its DRC copy; a preferred language never picks a dub', () => {
  for (const audioLanguage of [undefined, 'es', 'en']) {
    const chosen = chooseYouTubeFormats(https, { audioLanguage });
    assert.equal(chosen.video.format_id, '136');
    assert.equal(chosen.audio.format_id, '140-23', `with preferred language ${audioLanguage}`);
  }
  assert.equal(chooseYouTubeFormats(https.filter((f) => f.format_id !== '140-23' && f.format_id !== '139-23')).audio.format_id, '140-drc');
  const untagged = [row('136', { vcodec: 'avc1.4d401f', acodec: 'none', height: 720 }), row('140-0', { vcodec: 'none', acodec: 'mp4a.40.2', language: 'de', abr: 129 }), row('140-1', { vcodec: 'none', acodec: 'mp4a.40.2', language: 'nl', abr: 129 })];
  assert.equal(chooseYouTubeFormats(untagged, { audioLanguage: 'nl-BE' }).audio.format_id, '140-1');
  const skipped = [untagged[0], row('258', { vcodec: 'none', acodec: 'mp4a.40.2', audio_channels: 6, abr: 384, language_preference: 10 }),
    row('140-desc', { vcodec: 'none', acodec: 'mp4a.40.2', language: 'en-desc', language_preference: -10, abr: 200 }), row('251', { vcodec: 'none', acodec: 'opus', abr: 160 }), row('140', { vcodec: 'none', acodec: 'mp4a.40.2', abr: 129 })];
  assert.equal(chooseYouTubeFormats(skipped).audio.format_id, '140');
});

test('30 fps beats 60 fps at the same size; VP9/AV1 only when the client lists them; HDR never', () => {
  const ladder = [
    row('299', { vcodec: 'avc1.64002a', acodec: 'none', width: 1920, height: 1080, fps: 60, tbr: 6000 }),
    row('137', { vcodec: 'avc1.640028', acodec: 'none', width: 1920, height: 1080, fps: 30, tbr: 3000 }),
    row('298', { vcodec: 'avc1.4d4020', acodec: 'none', width: 1280, height: 720, fps: 60, tbr: 3000 }),
    row('303', { vcodec: 'vp9', acodec: 'none', width: 1920, height: 1080, fps: 60 }),
    row('701', { vcodec: 'av01.0.08M.10', acodec: 'none', width: 1920, height: 1080, fps: 30, dynamic_range: 'HDR10' }),
    row('140', { vcodec: 'none', acodec: 'mp4a.40.2', abr: 129 }),
  ];
  const chosen = chooseYouTubeFormats(ladder, { maxHeight: 1080 });
  assert.equal(chosen.video.format_id, '137');
  assert.deepEqual(chosen.sizes, [{ height: 1080, fps: 30 }, { height: 720, fps: 60 }], 'a size only offered at 60 fps says so');
  assert.equal(chooseYouTubeFormats(ladder).video.format_id, '298');
  const noAvc = ladder.filter((f) => !['137', '299'].includes(f.format_id));
  assert.equal(chooseYouTubeFormats(noAvc, { maxHeight: 1080 }).video.format_id, '298');
  assert.equal(chooseYouTubeFormats(noAvc, { maxHeight: 1080, codecs: ['vp9'] }).video.format_id, '303');
  assert.equal(chooseYouTubeFormats(ladder, { maxHeight: 1080, codecs: ['vp9', 'av1'] }).video.format_id, '137');
  assert.equal(chooseYouTubeFormats(noAvc.filter((f) => f.format_id !== '298' && f.format_id !== '303'), { maxHeight: 1080, codecs: ['av1'] }), null, 'HDR AV1 is never chosen');
  const muxed = chooseYouTubeFormats([row('18', { vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', width: 640, height: 360 }), ladder[1]]);
  assert.equal(muxed.video.format_id, '18'); assert.equal(muxed.audio, null);
});

test('sizes follow YouTube labels for vertical and wide pictures', () => {
  assert.equal(youtubeSize({ width: 1080, height: 1920 }), 1080);
  assert.equal(youtubeSize({ width: 1920, height: 804 }), 1080);
  assert.equal(youtubeSize({ width: 1440, height: 1080 }), 1080);
  assert.equal(youtubeSize({ width: 2560, height: 1440 }), 1440);
  assert.equal(youtubeSize({ width: 854, height: 480 }), 480);
  assert.equal(youtubeSize({ height: 720 }), 720);
  assert.equal(youtubeSize({}), 0);
  const vertical = [row('137', { vcodec: 'avc1', acodec: 'none', width: 1080, height: 1920 }), row('136', { vcodec: 'avc1', acodec: 'none', width: 720, height: 1280 }), row('140', { vcodec: 'none', acodec: 'mp4a.40.2' })];
  assert.equal(chooseYouTubeFormats(vertical, { maxHeight: 1080 }).video.format_id, '137');
  assert.equal(chooseYouTubeFormats(vertical).video.format_id, '136');
});

test('ceiling: chosen size, then screen limit, then owner default, then screen class (unknown is 720p)', () => {
  assert.equal(youtubeCeiling({}, undefined), 720);
  assert.equal(youtubeCeiling({ screenProfile: 'older' }, undefined), 720);
  assert.equal(youtubeCeiling({ screenProfile: 'newer' }, undefined), 1080);
  assert.equal(youtubeCeiling({ screenProfile: 'newer' }, '480'), 480, 'an owner default applies to every screen');
  assert.equal(youtubeCeiling({ screenProfile: 'newer' }, 'auto'), 1080);
  assert.equal(youtubeCeiling({ screenProfile: 'newer' }, '2160'), 1080, 'an invalid owner default means automatic');
  assert.equal(youtubeCeiling({ maxHeight: 1080 }, '480'), 1080, 'a screen override beats the owner default');
  assert.equal(youtubeCeiling({ height: 360, maxHeight: 1080 }, '480'), 360, 'a size chosen in the player wins');
});

test('playback options are validated at the boundary', () => {
  assert.deepEqual(youtubeOptions({}), { height: undefined, maxHeight: undefined, screenProfile: undefined, codecs: [], audioLanguage: undefined, subtitleLanguage: undefined });
  assert.deepEqual(youtubeOptions({ height: '360', maxHeight: '480', screenProfile: 'newer', codecs: 'VP9,hevc,av1,vp9', audioLanguage: 'pt-BR' }),
    { height: 360, maxHeight: 480, screenProfile: 'newer', codecs: ['vp9', 'av1'], audioLanguage: 'pt-BR', subtitleLanguage: undefined });
  assert.equal(youtubeOptions({ screenProfile: 'unknown' }).screenProfile, undefined);
  for (const query of [{ height: '2160' }, { maxHeight: '360' }, { height: ['720', '480'] }, { audioLanguage: 'english please' }, { codecs: ['vp9'] }])
    assert.throws(() => youtubeOptions(query), { status: 400 });
});

test('the local resolver selects from the printed list; the app forwards the ceiling to the internal resolver', async () => {
  let args;
  const output = JSON.stringify({ info: { id, is_live: false }, formats });
  const local = createYouTubeResolver({ enabled: true, resolverUrl: '', ownerMaxHeight: undefined, run: async (_binary, given) => { args = given; return { stdout: output }; } });
  const resolved = await local(id, undefined, { screenProfile: 'newer', audioLanguage: 'es' });
  assert.match(args[args.indexOf('--print') + 1], /"formats":%\(formats\.:\.\{format_id,url,vcodec,acodec,protocol,http_headers,has_drm,width,height,fps,dynamic_range,language,language_preference,format_note,tbr,abr,audio_channels\}\)j/);
  assert.ok(!args[args.indexOf('--print') + 1].includes('fragments'));
  assert.match(resolved.video.url, /itag\/270\//);
  assert.match(resolved.audio.url, /itag\/234-23\//);
  assert.equal(resolved.video.hls, true);
  assert.deepEqual(resolved.picture, { height: 1080, fps: 24, codec: 'avc1' });
  assert.equal(resolved.sizes.length, 6);

  const oldFetch = globalThis.fetch, urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return Response.json({ isLive: false, video: { url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=136', headers: {} }, audio: { url: 'https://rr1---sn-test.googlevideo.com/videoplayback?itag=140', headers: {} },
    sizes: [{ height: 720, fps: 30 }, { height: 999, fps: 30 }, { height: '480' }], picture: { height: 720, fps: 24, codec: 'avc1', url: 'x' } }); };
  try {
    const remote = createYouTubeResolver({ resolverUrl: 'http://youtube:4180', ownerMaxHeight: '480' });
    const result = await remote(id, undefined, { codecs: ['vp9'], audioLanguage: 'en' });
    assert.deepEqual(result.sizes, [{ height: 720, fps: 30 }], 'only listed sizes survive');
    assert.deepEqual(result.picture, { height: 720, fps: 24, codec: 'avc1' });
    await remote(id, undefined, { height: 1080 });
  } finally { globalThis.fetch = oldFetch; }
  assert.deepEqual(urls, [`http://youtube:4180/resolve/${id}?height=480&codecs=vp9&audioLanguage=en`, `http://youtube:4180/resolve/${id}?height=1080`]);
});
