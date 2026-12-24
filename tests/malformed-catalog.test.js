import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { appFixture } from './helpers/app-fixture.js';
import { stremioProviderFixture, animeSeries } from './helpers/stremio-fixture.js';
import { plainText, mediaTime } from '../server/text.js';
import { parseXtreamEpisodes } from '../server/providers.js';

const broken = { toString: 1, valueOf: 1 };
test('only text and finite numbers become text or dates', () => {
  assert.equal(plainText('A <b>film</b>'), 'A film');
  assert.equal(plainText(1917), '1917');
  for (const value of [broken, {}, [], ['a'], true, null, undefined, NaN, Infinity]) assert.equal(plainText(value), '');
  for (const value of [broken, {}, [], null, undefined, '']) assert.equal(mediaTime(value), undefined);
});

test('malformed catalogue rows neither stop the server nor hide the other titles', async t => {
  const fields = ['name', 'category_id', 'added', 'last_modified', 'stream_icon', 'cover', 'plot', 'year', 'releaseDate', 'rating', 'rating_5based', 'tmdb', 'tmdb_id', 'tv_archive', 'tv_archive_duration', 'epg_channel_id'];
  const rows = id => [null, 'text', 7, [], { [id]: broken, name: 'No number' }, ...fields.map((field, i) => ({ [id]: 100 + i, name: `Row ${i}`, category_id: 2, [field]: broken })),
    { [id]: 200, name: 'Dated', category_id: 2, releaseDate: 1999 }, { [id]: 201, name: 'Good', category_id: 2 }];
  const categories = [null, 'text', { category_id: broken, category_name: 'Bad' }, { category_id: 2, category_name: broken }, { category_id: 3, category_name: 'World' }];
  const f = await appFixture(t, async url => {
    const action = url.searchParams.get('action');
    if (action?.endsWith('_streams') || action === 'get_series') await delay(20);
    return {
      get_vod_streams: rows('stream_id'), get_series: rows('series_id'), get_live_streams: rows('stream_id'),
      get_vod_categories: categories, get_series_categories: categories, get_live_categories: categories,
      get_short_epg: { epg_listings: [null, { title: broken, start_timestamp: 'never', stop_timestamp: broken }, { title: Buffer.from('News').toString('base64'), start_timestamp: '1700000000', stop_timestamp: '1700003600' }] },
    }[action] ?? { user_info: { auth: 1 } };
  });
  const id = f.store.saveConnection(f.owner.id, { type: 'xtream', name: 'IPTV', config: { url: 'https://iptv.example', username: 'u', password: 'p' } }).id;
  for (const kind of ['movie', 'series', 'live']) {
    const page = await f.request(`/catalog?connectionId=${id}&kind=${kind}&limit=100`);
    assert.equal(page.status, 200, page.raw);
    const titles = page.data.items.map(item => item.title);
    for (const title of ['Good', 'Dated', 'Row 1', 'Row 8']) assert.ok(titles.includes(title), `${kind} ${title}`);
    assert.equal(titles.length, fields.length + 2);
    if (kind !== 'live') assert.equal(page.data.items.find(item => item.title === 'Dated').year, '1999');
  }
  const epg = await f.request(`/epg?connectionId=${id}&itemId=201`);
  assert.equal(epg.status, 200, epg.raw);
  assert.equal(epg.data.programs.at(-1).title, 'News');
  await delay(20);
  assert.equal((await f.request(`/catalog?connectionId=${id}&kind=all`)).status, 200);
});

test('malformed episodes do not hide the rest of a series', () => {
  const fields = ['season', 'episode_num', 'container_extension', 'title', 'info'];
  const items = parseXtreamEpisodes({ series_id: 8, info: { name: broken, cover: broken }, episodes: { 1: [null, 'text', { id: broken },
    ...fields.map((field, i) => ({ id: i, title: 'Row', [field]: broken })),
    { id: 20, title: 'Plot', info: { plot: broken, duration_secs: broken, movie_image: broken } }, { id: 0, title: 'Zero' }, { id: 30, title: 'Pilot', container_extension: 'mkv' }] } }, 'c');
  assert.equal(items.length, 7);
  assert.ok(items.some(item => item.id === '8:30:mkv' && item.title === 'Pilot'));
});

test('a malformed Stremio title or stream does not hide the others', async t => {
  const provider = stremioProviderFixture();
  provider.state.animeCatalog = [null, { ...animeSeries, id: 'mal:8', name: broken, runtime: broken }, animeSeries];
  provider.state.streams = [{ name: broken, url: broken, infoHash: broken }, { name: 'Direct', url: 'https://video.example/movie.mp4' }];
  const f = await appFixture(t, provider.request, { dependencies: { requestRemote: async () => ({ headers: {}, resume() {} }) } });
  const added = await f.request('/stremio/addon', { url: 'https://anime.example/configured/manifest.json' });
  assert.equal(added.status, 201, added.raw);
  const page = await f.request(`/catalog?connectionId=${added.data.connection.id}&kind=anime`);
  assert.equal(page.status, 200, page.raw);
  assert.ok(page.data.items.some(item => item.title === animeSeries.name));
  assert.equal(page.data.items.length, 2);
  const sources = await f.request('/stremio/addon', { url: 'https://addon.example/key/manifest.json' });
  const { stremioIdentity } = await import('../server/stremio.js');
  const options = await f.request(`/playback/options?connectionId=${sources.data.connection.id}&itemId=${stremioIdentity('movie', 'ttmovie')}`);
  assert.equal(options.status, 200, options.raw);
  assert.ok(options.data.sources.some(source => source.label === 'Direct' && !source.unavailable));
});
