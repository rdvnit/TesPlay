import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { openSubtitlesHash, rankSubtitles, releaseInfo, remoteFileHash, streamReleaseName, subtitleScore } from '../server/subtitle-match.js';
import { labelSubtitles } from '../server/stremio.js';

function fakeFile(size) {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}
function reference(bytes) {
  let lo = bytes.length % 2 ** 32, hi = Math.floor(bytes.length / 2 ** 32);
  for (const start of [0, bytes.length - 65536]) for (let o = start; o < start + 65536; o += 8) {
    lo += bytes.readUInt32LE(o); hi += bytes.readUInt32LE(o + 4) + Math.floor(lo / 2 ** 32); lo %= 2 ** 32; hi %= 2 ** 32;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

test('OpenSubtitles hash matches the reference algorithm', () => {
  const file = fakeFile(300000);
  assert.equal(openSubtitlesHash(file.length, file.subarray(0, 65536), file.subarray(-65536)), reference(file));
  assert.equal(openSubtitlesHash(1000, file.subarray(0, 65536), file.subarray(-65536)), null);
});

test('remote hash reads two ranges and gives up on hosts without range support', async () => {
  const file = fakeFile(400000), seen = [];
  const request = async (_url, { headers }) => {
    seen.push(headers.Range);
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(headers.Range).map(Number);
    const body = Readable.from([file.subarray(a, b + 1)]);
    return Object.assign(body, { statusCode: 206, headers: { 'content-range': `bytes ${a}-${b}/${file.length}` } });
  };
  assert.deepEqual(await remoteFileHash(request, 'https://video.example/a.mkv', { Cookie: 'x' }), { hash: reference(file), size: file.length });
  assert.deepEqual(seen, ['bytes=0-65535', `bytes=${file.length - 65536}-${file.length - 1}`]);
  const plain = async () => Object.assign(Readable.from([file]), { statusCode: 200, headers: {} });
  assert.equal(await remoteFileHash(plain, 'https://video.example/a.mkv'), null);
  assert.equal(await remoteFileHash(async () => { throw new Error('down'); }, 'https://video.example/a.mkv'), null);
});

test('release names are parsed into group, source, service and episode', () => {
  const info = releaseInfo('The.Show.S02E05.Title.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv');
  assert.equal(info.group, 'ntb'); assert.equal(info.source, 'webdl'); assert.equal(info.service, 'amzn');
  assert.equal(info.resolution, '1080'); assert.equal(info.episode, '2x5'); assert.equal(info.edition, null);
  assert.equal(releaseInfo('Movie.2019.Extended.2160p.UHD.BluRay.REMUX.HDR.HEVC-FGT').source, 'remux');
  assert.equal(releaseInfo('Movie.2019.Extended.2160p.UHD.BluRay.REMUX.HDR.HEVC-FGT').edition, 'extended');
  assert.equal(releaseInfo('Movie 2019 1080p WEBRip x265-RARBG').source, 'webrip');
  assert.equal(streamReleaseName({ title: 'Movie 2019\nMovie.2019.1080p.BluRay.x264-SPARKS.mkv\n👤 12 💾 8 GB', url: 'https://x.example/play/abc' }), 'Movie.2019.1080p.BluRay.x264-SPARKS.mkv');
  assert.equal(streamReleaseName({ behaviorHints: { filename: 'a.mkv' }, title: 'b' }), 'a.mkv');
  assert.equal(streamReleaseName({ url: 'https://x.example/dl/Movie.2019.720p.HDTV.mkv' }), 'Movie.2019.720p.HDTV.mkv');
});

test('subtitles rank hash matches, then the same release, then related releases', () => {
  const video = { hash: 'abcdef0123456789', release: releaseInfo('Movie.2019.1080p.BluRay.x264-SPARKS.mkv') };
  const subs = [
    { id: 'web', lang: 'eng', url: 'https://s.example/1', name: 'Movie.2019.1080p.WEB-DL.DD5.1.H264-FGT' },
    { id: 'plain', lang: 'eng', url: 'https://s.example/2' },
    { id: 'same', lang: 'eng', url: 'https://s.example/3', releaseName: 'Movie.2019.720p.BluRay.x264-SPARKS' },
    { id: 'hash', lang: 'eng', url: 'https://s.example/4', m: 'h' },
    { id: 'bluray', lang: 'eng', url: 'https://s.example/5', title: 'Movie.2019.1080p.BluRay.x264-AMIABLE' },
  ];
  const ranked = rankSubtitles(subs, video);
  assert.deepEqual(ranked.map(s => s.id), ['hash', 'same', 'bluray', 'plain', 'web']);
  assert.deepEqual(ranked.map(s => s.match), ['file', 'release', 'similar', null, null]);
  assert.equal(subtitleScore({ url: 'https://s.example/x', name: 'Show.S01E03.1080p.WEB-DL-NTb' }, { hash: null, release: releaseInfo('Show.S01E04.1080p.WEB-DL-NTb.mkv') }).score, -500);
  assert.deepEqual(rankSubtitles(subs.slice(0, 2), { hash: null, release: null }).map(s => s.id), ['web', 'plain']);
});

test('labels name the match after the language number', () => {
  assert.deepEqual(labelSubtitles([{ language: 'eng', match: 'file' }, { language: 'eng' }, { language: 'spa', match: 'release' }]).map(s => s.label),
    ['English 1 · Matches this file', 'English 2', 'Spanish · Same release']);
});
