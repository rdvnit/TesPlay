import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseRelease, compareVersions, createYtDlpUpdater, scriptsVersion, validVersion } from '../server/ytdlp-updater.js';

const now = Date.parse('2026-12-24T12:00:00Z');
const hash = 'a'.repeat(64);
const wheel = (version, age = 48, extra = {}) => [{
  filename: `yt_dlp-${version}-py3-none-any.whl`, url: `https://files.pythonhosted.org/packages/c8/b0/ab/yt_dlp-${version}-py3-none-any.whl`,
  digests: { sha256: hash }, upload_time_iso_8601: new Date(now - age * 3600000).toISOString(), yanked: false, ...extra,
}];
const scripts = (age = 48, extra = {}) => wheel('0.9.0', age, { filename: 'yt_dlp_ejs-0.9.0-py3-none-any.whl', url: 'https://files.pythonhosted.org/packages/96/5b/28/yt_dlp_ejs-0.9.0-py3-none-any.whl', ...extra });
const needs = ['certifi>=2026.10.19; extra == "default"', 'yt-dlp-ejs==0.9.0; extra == "default"', 'yt-dlp-ejs==0.9.0; extra == "pin"'];
const builtIn = '/opt/yt-dlp/bin/yt-dlp';
const playable = JSON.stringify({ info: { id: 'jNQXAC9IVRw' }, formats: [{ format_id: '18', url: 'https://test.googlevideo.com/v?signed=secret', vcodec: 'avc1', acodec: 'mp4a', protocol: 'https', width: 320, height: 240 }] });

async function fixture(t, { releases = {}, state, folders = [], enabled = true, missing = false, resolves = () => true, installs = () => true, startsUp = () => true, builtInVersion = '2026.12.12' } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'ytdlp-updater-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const versions = join(directory, 'versions');
  for (const name of folders) await mkdir(join(versions, name), { recursive: true });
  if (state) await writeFile(join(directory, 'state.json'), typeof state === 'string' ? state : JSON.stringify(state));
  const calls = [], logs = [], timers = [];
  const control = { releases, resolves, installs, startsUp, online: true, requires: needs, ejs: scripts() };
  const nameOf = (file) => file === builtIn ? 'built-in' : file.slice(versions.length + 1).split('/')[0];
  const updater = createYtDlpUpdater({
    builtIn, enabled, directory: missing ? join(directory, 'missing') : directory, clock: () => now, random: () => 0.5, log: (line) => logs.push(line),
    schedule: (action, delay) => { timers.push({ action, delay }); },
    request: async (url) => { calls.push(['fetch', url]); if (!control.online) throw new Error('offline'); return { ok: true, json: async () => url.includes('/yt-dlp-ejs/') ? { urls: control.ejs } : url.endsWith('/yt-dlp/json') ? { releases: control.releases } : { info: { requires_dist: control.requires } } }; },
    run: async (file, args, options) => {
      calls.push([file, args, options]);
      if (args.includes('venv')) { await mkdir(args.at(-1), { recursive: true }); return { stdout: '' }; }
      if (args.includes('install')) { if (!control.installs()) throw Object.assign(new Error('pip failed'), { stderr: 'notice\nERROR: No space left https://user:secret@example.com/x on device\n' }); return { stdout: '' }; }
      const name = nameOf(file);
      if (!control.startsUp(name)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (args.includes('--version')) return { stdout: `${name === 'built-in' ? builtInVersion : name}\n` };
      if (!control.resolves(name)) throw new Error('blocked');
      return { stdout: playable };
    },
  });
  return { updater, calls, logs, timers, control, directory, versions, saved: async () => JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')), path: (version) => join(versions, version, 'bin', 'yt-dlp') };
}

test('versions are checked strictly and compared by number', () => {
  for (const value of ['2026.12.12', '2026.1.5', '2026.01.05', '2026.1.5.1']) assert.ok(validVersion(value), value);
  for (const value of ['2026.12.12.dev0', '2026.12', '2026.12.12\n', '../2026.12.12', '--help', '2026.12.12; id', null, 2026]) assert.ok(!validVersion(value), String(value));
  assert.equal(compareVersions('2026.01.05', '2026.1.5'), 0);
  assert.ok(compareVersions('2026.10.1', '2026.9.30') > 0);
  assert.ok(compareVersions('2026.12.12.1', '2026.12.12') > 0);
});

test('only a newer stable wheel from PyPI with a checksum and a day of age is chosen', () => {
  const pick = (releases) => chooseRelease(releases, '2026.12.12', now);
  assert.equal(pick({ '2026.12.20': wheel('2026.12.20'), '2026.12.18': wheel('2026.12.18') }).release.requirement,
    `yt-dlp[default] @ https://files.pythonhosted.org/packages/c8/b0/ab/yt_dlp-2026.12.20-py3-none-any.whl#sha256=${hash}`);
  assert.deepEqual(pick({ '2026.12.24': wheel('2026.12.24', 23) }), { release: null, waiting: '2026.12.24' });
  assert.equal(pick({ '2026.12.24': wheel('2026.12.24', 23), '2026.12.18': wheel('2026.12.18') }).release.version, '2026.12.18');
  for (const extra of [{ yanked: true }, { digests: {} }, { url: 'https://example.com/packages/ab/yt_dlp-2026.12.20-py3-none-any.whl' }, { url: undefined }]) assert.equal(pick({ '2026.12.20': wheel('2026.12.20', 48, extra) }).release, null);
  assert.equal(pick({ '2026.12.20': wheel('2026.12.20', 48, { upload_time_iso_8601: 'soon' }) }).release, null);
  for (const version of ['2026.12.12', '2026.11.1', '2026.12.20.dev0', '../../evil']) assert.deepEqual(pick({ [version]: wheel(version) }), { release: null, waiting: null });
  assert.equal(pick(undefined).release, null);
});

test('a tested update is used for new videos without a restart, and one previous version stays', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') } });
  await f.updater.start();
  assert.equal(f.updater.binary(), builtIn);
  assert.ok(f.timers[0].delay >= 60000 && f.timers[0].delay <= 600000);
  await f.timers[0].action();
  assert.equal(f.updater.binary(), f.path('2026.12.20'));
  assert.ok(f.timers[1].delay >= 86400000);
  const install = f.calls.find(([, args]) => args.includes('install'));
  assert.equal(install[0], '/opt/yt-dlp/bin/pip');
  assert.ok(install[1].includes(':all:') && install[1].includes('--no-cache-dir'));
  assert.deepEqual(install[1].slice(-5), ['--no-index', '--find-links', '/opt/yt-dlp/wheels',
    `yt-dlp[default] @ https://files.pythonhosted.org/packages/c8/b0/ab/yt_dlp-2026.12.20-py3-none-any.whl#sha256=${hash}`,
    `yt-dlp-ejs @ https://files.pythonhosted.org/packages/96/5b/28/yt_dlp_ejs-0.9.0-py3-none-any.whl#sha256=${hash}`]);
  assert.equal(install[2].env.TMPDIR, join(f.directory, 'tmp'));
  assert.ok(f.calls.some(([file, args]) => file === f.path('2026.12.20') && args.includes('--skip-download')));
  assert.deepEqual(f.updater.status(), { version: '2026.12.20', source: 'updated', autoUpdate: true, lastCheck: { at: '2026-12-24T12:00:00.000Z', result: 'updated', version: '2026.12.20' } });
  assert.equal((await f.updater.check()).result, 'current');
  for (const version of ['2026.12.21', '2026.12.22']) { f.control.releases = { [version]: wheel(version) }; await f.updater.check(); }
  assert.deepEqual(await f.saved(), { active: '2026.12.22', previous: '2026.12.21', rejected: [] });
  assert.deepEqual((await readdir(f.versions)).sort(), ['2026.12.21', '2026.12.22']);
  assert.ok(!(await readdir(f.directory)).includes('tmp'));
  assert.ok(!f.logs.join('\n').includes('secret') && !f.logs.join('\n').includes('http'));
});

test('a release under a day old waits without an install', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.24': wheel('2026.12.24', 2) } });
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'too-new');
  assert.ok(!f.calls.some(([, args]) => args.includes('install')));
});

test('the scripts yt-dlp needs get the same checks, and nothing else is downloaded', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') } });
  await f.updater.start();
  const installs = () => f.calls.filter(([, args]) => args.includes('install'));
  for (const [change, result] of [[{ ejs: scripts(2) }, 'too-new'], [{ ejs: scripts(48, { digests: {} }) }, 'check-failed'], [{ ejs: scripts(48, { yanked: true }) }, 'check-failed'], [{ ejs: undefined }, 'check-failed'], [{ requires: ['yt-dlp-ejs>=0.9.0'] }, 'check-failed']]) {
    Object.assign(f.control, { ejs: scripts(), requires: needs }, change);
    assert.equal((await f.updater.check()).result, result);
    assert.equal(installs().length, 0);
  }
  Object.assign(f.control, { ejs: undefined, requires: null });
  assert.equal((await f.updater.check()).result, 'updated');
  assert.ok(installs()[0][1].includes('--no-index') && !installs()[0][1].some((part) => part.startsWith('yt-dlp-ejs')));
  assert.equal(scriptsVersion(needs), '0.9.0');
  assert.throws(() => scriptsVersion([...needs, 'yt-dlp-ejs==0.9.1; extra == "pin"']));
  for (const line of ['yt-dlp-ejs', 'yt-dlp-ejs==0.9.*', 'yt_dlp_ejs==0.9.0', 'yt-dlp-ejs @ https://example.com/a.whl', 'yt-dlp-ejs==0.9.0,!=1']) assert.throws(() => scriptsVersion([line]), line);
});

test('a version that fails while the current one works is rejected and not tried again', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') }, resolves: (name) => name === 'built-in' });
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'rejected');
  assert.equal(f.updater.binary(), builtIn);
  assert.deepEqual(await readdir(f.versions), []);
  assert.deepEqual((await f.saved()).rejected, ['2026.12.20']);
  const installs = () => f.calls.filter(([, args]) => args.includes('install')).length;
  assert.equal(installs(), 1);
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'rejected');
  assert.equal(installs(), 1);
  f.control.releases = { '2026.12.21': wheel('2026.12.21') }; f.control.resolves = () => true;
  assert.equal((await f.updater.check()).result, 'updated');
  assert.deepEqual((await f.saved()).rejected, []);
});

test('one passing hiccup does not reject a version', async (t) => {
  let tries = 0;
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') }, resolves: (name) => name === 'built-in' || ++tries > 1 });
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'updated');
});

test('when no version reaches YouTube nothing changes and the update is tried again', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') }, resolves: () => false });
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'untested');
  assert.equal(f.updater.binary(), builtIn);
  assert.deepEqual(await readdir(f.versions), []);
  f.control.resolves = () => true;
  assert.equal((await f.updater.check()).result, 'updated');
});

test('a failed download or failed question to PyPI keeps the current version', async (t) => {
  const f = await fixture(t, { releases: { '2026.12.20': wheel('2026.12.20') }, installs: () => false });
  await f.updater.start();
  assert.equal((await f.updater.check()).result, 'install-failed');
  assert.equal(f.logs.at(-1), 'yt-dlp: 2026.12.20 could not be installed, keeping 2026.12.12 (No space left on device)');
  assert.deepEqual(await readdir(f.versions), []);
  f.control.online = false;
  assert.equal((await f.updater.check()).result, 'check-failed');
  assert.equal(f.updater.binary(), builtIn);
});

test('start uses the newest accepted version that runs and removes leftovers', async (t) => {
  const options = { state: { active: '2026.12.20', previous: '2026.12.18', rejected: [] }, folders: ['2026.12.20', '2026.12.18', '2026.12.22', 'junk'] };
  const good = await fixture(t, options);
  await good.updater.start();
  assert.equal(good.updater.binary(), good.path('2026.12.20'));
  assert.deepEqual((await readdir(good.versions)).sort(), ['2026.12.18', '2026.12.20']);
  const older = await fixture(t, { ...options, startsUp: (name) => name !== '2026.12.20' });
  await older.updater.start();
  assert.equal(older.updater.binary(), older.path('2026.12.18'));
  const none = await fixture(t, { ...options, startsUp: (name) => name === 'built-in' });
  await none.updater.start();
  assert.equal(none.updater.binary(), builtIn);
  const newerImage = await fixture(t, { ...options, builtInVersion: '2026.12.21' });
  await newerImage.updater.start();
  assert.equal(newerImage.updater.binary(), builtIn);
  assert.deepEqual(await readdir(newerImage.versions), []);
  for (const state of ['{broken', { active: '../../bin', previous: 5, rejected: 'x' }]) {
    const damaged = await fixture(t, { state });
    await damaged.updater.start();
    assert.equal(damaged.updater.binary(), builtIn);
  }
});

test('an update that stops starting falls back during a request, but a refused video does not', async (t) => {
  const f = await fixture(t, { state: { active: '2026.12.20', previous: null, rejected: [] }, folders: ['2026.12.20'] });
  await f.updater.start();
  f.control.resolves = () => false;
  await assert.rejects(f.updater.run(f.updater.binary(), ['--print'], {}), /blocked/);
  assert.equal(f.updater.binary(), f.path('2026.12.20'));
  f.control.resolves = () => true; f.control.startsUp = (name) => name === 'built-in';
  const answers = await Promise.all([1, 2].map(() => f.updater.run(f.path('2026.12.20'), ['--print'], {})));
  assert.deepEqual(answers.map((answer) => answer.stdout), [playable, playable]);
  assert.equal(f.updater.binary(), builtIn);
  assert.equal((await f.saved()).active, null);
});

test('a missing folder or the off setting leaves the built-in version alone', async (t) => {
  for (const options of [{ missing: true }, { enabled: false, state: { active: '2026.12.20' }, folders: ['2026.12.20'] }]) {
    const f = await fixture(t, options);
    await f.updater.start();
    assert.equal(f.updater.binary(), builtIn);
    assert.equal(f.logs.length, 1);
    assert.equal(f.timers.length, 0);
    assert.equal(f.updater.status().autoUpdate, false);
    assert.equal(f.updater.status().version, '2026.12.12');
  }
});
