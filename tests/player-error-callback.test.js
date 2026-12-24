import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const code = ts.transpileModule(readFileSync(new URL('../src/Player.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

async function mount({ resolve = async () => ({ url: '/api/media/fixture', type: 'video' }), resume = 0 } = {}) {
  const media = [], resolves = [], released = [], marked = [];
  const slots = [], calls = [], events = [];
  let cursor = 0, pending = [];
  function slot(create) { const index = cursor++; return slots[index] ??= create(); }
  const hooks = {
    useState(initial) {
      const current = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }));
      return [current.value, value => { current.value = typeof value === 'function' ? value(current.value) : value; }];
    },
    useRef(initial) { return slot(() => ({ current: initial })); },
    useEffect(effect, dependencies) {
      const current = slot(() => ({}));
      if (!current.dependencies || dependencies?.some((value, i) => !Object.is(value, current.dependencies[i]))) {
        pending.push(() => { current.cleanup?.(); current.cleanup = effect(); });
        current.dependencies = dependencies;
      }
    },
  };
  function TesPlayerStub() {}
  class ApiError extends Error {}
  const modules = {
    react: hooks,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-dom': { createPortal: node => node },
    'lucide-react': { X: 'icon', LoaderCircle: 'icon', SkipForward: 'icon', MonitorPlay: 'icon', TriangleAlert: 'icon', Users: 'icon', RotateCw: 'icon', Play: 'icon', Pause: 'icon', Maximize: 'icon' },
    './playback-audio': { getPlaybackAudio() {}, beginPlaybackGesture() {} },
    './media-source': { mediaSource: { setPlaying: value => media.push(value), close: () => media.push('closed') } },
    './design/ui': { Button: () => null, Sheet: () => null, Switch: () => null },
    './home-rows': { artTitle: item => item.title, episodeLabel: () => '' },
    './screen-preferences': { passengerNoticeDue: () => false, markPassengerNoticeShown() {}, writeScreenPreferences() {} },
    './retain-player-dialog': { retainPlayerDialog: () => () => {} },
    './api': {
      ApiError, errorMessage: error => error.message,
      async api(path, body) { calls.push({ path, body }); return {}; },
    },
    './playback-selection': {
      async resolvePlayback(item, settings, signal, defaults, server) { resolves.push(server); return resolve(server, resolves.length); },
      async releasePlayback(url) { released.push(url); },
      serverVod: p => p.route === 'server' && p.processing && !p.isLive ? { start: p.processing.startSeconds, duration: p.processing.durationSeconds } : null,
    },
    './screen-capabilities': { async markUndecodable(keys) { marked.push([...keys]); } },
    './TesPlayer': { default: TesPlayerStub },
    './PlayerEpisodes': { default: () => null },
    './remote-state': { idleRemotePlayback: {} },
  };
  const exports = {};
  vm.runInNewContext(code, {
    exports, crypto: webcrypto, AbortController,
    require(name) { if (name.endsWith('.css')) return {}; assert.ok(modules[name], `Unexpected dependency ${name}`); return modules[name]; },
    EventSource: class { constructor(url) { this.url = url; this.closed = false; events.push(this); } close() { this.closed = true; } },
    window: { addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {} },
  });
  const props = { item: { id: 'fixture', type: 'video', title: 'Playback regression', source: 'Local' }, resume, onClose() {} };
  let tree;
  function render() {
    cursor = 0; pending = []; tree = exports.default(props);
    for (const effect of pending) effect();
    return tree;
  }
  function find(value, predicate) {
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value)) { for (const child of value) { const match = find(child, predicate); if (match) return match; } return null; }
    if (predicate(value)) return value;
    return find(value.props?.children, predicate);
  }
  render();
  await new Promise(resolve => setImmediate(resolve));
  render();
  const player = () => find(tree, node => node.type === TesPlayerStub);
  assert.ok(player(), 'Resolved playback mounts TesPlayer');
  return { player, calls, events, render, media, resolves, released, marked, alert: () => find(tree, node => node.props?.role === 'alert') };
}
const settle = async f => { f.render(); await new Promise(resolve => setImmediate(resolve)); f.render(); };

test('a codec failure switches to server processing at the current position once, then errors show', async () => {
  const f = await mount({ resolve: async server => server
    ? { url: '/api/media/m_server', type: 'hls', route: 'server', isLive: false, processing: { mode: 'copy', startSeconds: 300, durationSeconds: 3000 } }
    : { url: '/api/media/m_browser', type: 'video', route: 'browser' } });
  assert.equal(f.player().props.onServerRoute(300, true, ['ac3']), true);
  await settle(f);
  assert.deepEqual(f.resolves.map(s => s && { ...s }), [undefined, { start: 300 }]);
  assert.deepEqual(f.released, ['/api/media/m_browser'], 'the old ticket is released before the server request');
  assert.deepEqual(f.marked, [['ac3']], 'the refused codec is reported before the server request');
  assert.equal(f.player().props.playback.url, '/api/media/m_server');
  assert.equal(f.player().props.resume, 300);
  assert.equal(f.player().props.onServerRoute(310, true), false);
  assert.equal(f.player().props.onServerRoute(1200, false), true, 'seeks outside the produced part always restart the job');
  await settle(f);
  assert.deepEqual({ ...f.resolves.at(-1) }, { start: 1200 });
  assert.equal(f.released.at(-1), '/api/media/m_server');
});

test('when the server cannot take over, the title goes back to the browser route instead of failing', async () => {
  const f = await mount({ resolve: async server => {
    if (server) throw new Error('The server is already converting as many videos as allowed.');
    return { url: '/api/media/m_browser', type: 'video', route: 'browser' };
  } });
  assert.equal(f.player().props.onServerRoute(300, true, ['ac3']), true);
  await settle(f);
  await settle(f);
  assert.deepEqual(f.resolves.map(s => s && { ...s }), [undefined, { start: 300 }, undefined]);
  assert.equal(f.player().props.resume, 300);
  assert.equal(f.player().props.onServerRoute(300, true), false, 'the server is not tried twice');
  assert.equal(f.alert(), null);
});

test('an unsupported browser-route descriptor is not requested twice: the server already chose the best route', async () => {
  const f = await mount({ resume: 42, resolve: async () => ({ url: '/api/media/m_browser', type: 'hls', route: 'browser', unsupported: true }) });
  assert.deepEqual(f.resolves.map(s => s && { ...s }), [undefined]);
  assert.equal(f.player().props.onServerRoute(42, true, []), true, 'a codec failure may still try the server once');
});

test('a server VOD that starts before the resume position is requested again from there', async () => {
  const f = await mount({ resume: 600, resolve: async server => ({ url: `/api/media/m_${server?.start ?? 0}`, type: 'hls', route: 'server', isLive: false, processing: { mode: 'copy', startSeconds: server?.start ?? 0, durationSeconds: 3000 } }) });
  assert.deepEqual(f.resolves.map(s => s && { ...s }), [undefined, { start: 600 }]);
  assert.deepEqual(f.released, ['/api/media/m_0']);
  assert.equal(f.player().props.playback.url, '/api/media/m_600');
});

test('the playing error-clear callback retains the resolved video', async () => {
  const f = await mount();
  f.player().props.onError('');
  f.render();
  assert.ok(f.player(), 'A successful playing state must not unmount the video');
  assert.equal(f.calls.length, 0, 'Playback does not require billing or stream acquisition');
  assert.equal(f.alert(), null);
});

test('a real player error removes the failed video and displays its message', async () => {
  const f = await mount();
  f.player().props.onError('The decoder could not play this source.');
  f.render();
  assert.equal(f.player(), null);
  assert.ok(f.alert());
  assert.deepEqual(f.media, [false], 'the car controls stop showing it as playing');
});

test('automatic retries are counted across the remount and reset by playback or a manual retry', async () => {
  const f = await mount();
  const retry = async automatic => {
    f.player().props.onRetry(automatic);
    f.render();
    await new Promise(resolve => setImmediate(resolve));
    f.render();
    assert.ok(f.player(), 'The retried title resolves and mounts a fresh player');
  };
  assert.equal(f.player().props.autoRetries, 0);
  await retry(true);
  assert.equal(f.player().props.autoRetries, 1);
  await retry(true);
  assert.equal(f.player().props.autoRetries, 2, 'The fresh player knows its retry budget is spent');
  f.player().props.onPlaying(false);
  f.render();
  assert.equal(f.player().props.autoRetries, 2, 'A stream that only just started has not recovered yet');
  await retry(false);
  assert.equal(f.player().props.autoRetries, 0, 'A manual retry starts a new budget');
  await retry(true);
  f.player().props.onPlaying();
  f.render();
  assert.equal(f.player().props.autoRetries, 0, 'Playing again restores the budget');
});
