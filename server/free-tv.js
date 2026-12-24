import { readFileSync } from 'node:fs';
import { providerError } from './media.js';
import { httpError } from './security.js';

export const FREE_TV_ID = 'freetv';
export const freeTvChannels = JSON.parse(readFileSync(new URL('../shared/free-tv.json', import.meta.url), 'utf8')).channels;

export const freeTvConnection = () => ({
  id: FREE_TV_ID, type: 'freetv', name: 'Free TV', createdAt: '1970-01-01T00:00:00.000Z', configured: true,
  summary: 'Official free news channels', builtIn: true, shared: true, config: {},
});

export function createFreeTv(app, { art, itemBase, ensure, media, paginate, ctx }) {
  app.get('/api/free-tv', (req, res) => res.json({ enabled: ctx.freeTvEnabled ? ctx.freeTvEnabled() : true, channels: freeTvChannels.length }));
  app.put('/api/free-tv', (req, res) => {
    if (req.user?.role !== 'owner' || req.session?.scope === 'remote') throw httpError(403, 'Only the server owner can change Free TV.');
    if (typeof req.body?.enabled !== 'boolean') throw httpError(400, 'Choose whether Free TV is on.');
    ctx.setFreeTvEnabled?.(req.body.enabled);
    res.json({ enabled: req.body.enabled });
  });
  const channel = value => {
    const entry = freeTvChannels.find(x => x.id === value);
    if (!entry) throw providerError('This Free TV channel is no longer available.', 404);
    return entry;
  };
  return {
    async test() {},
    async label(_req, _c, id) { const x = channel(id); return { type: 'live', title: x.name, category: x.region }; },
    async catalog(req, c, query) {
      ensure(req, c, { type: 'live' });
      const items = freeTvChannels.map(x => itemBase(c, { id: x.id, title: x.name, type: 'live', category: x.region, artwork: 'logo', source: 'Free TV' }));
      const paged = paginate(items, query);
      return { ...paged, items: paged.items.map(item => ({ ...item, poster: art(req, c, freeTvChannels.find(x => x.id === item.id).logo) })),
        categories: [...new Set(items.map(x => x.category))].map(id => ({ id, name: id })) };
    },
    async playback(req, c, query) {
      ensure(req, c, { type: 'live' });
      const entry = channel(String(query.itemId || ''));
      return { url: media.register(req, c, { url: entry.url, kind: 'hls' }), type: 'hls', isLive: true, provider: 'freetv', streamKind: 'direct-file' };
    },
  };
}
