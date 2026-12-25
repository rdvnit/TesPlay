import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createYouTubeResolver } from './youtube.js';
const execute = promisify(execFile);
const DAY = 24 * 60 * 60 * 1000;
const PROBE_VIDEO = 'jNQXAC9IVRw';

export const validVersion = (value) => typeof value === 'string' && /^20\d{2}\.\d{1,2}\.\d{1,2}(?:\.\d{1,6})?$/.test(value);
export function compareVersions(a, b) {
  const left = String(a || '0').split('.').map(Number), right = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 4; i++) if ((left[i] || 0) !== (right[i] || 0)) return (left[i] || 0) - (right[i] || 0);
  return 0;
}

function findWheel(name, version, files, now) {
  const wheel = (Array.isArray(files) ? files : []).find((file) => file?.filename === `${name.replaceAll('-', '_')}-${version}-py3-none-any.whl` && !file.yanked);
  const address = wheel && URL.parse(wheel.url);
  if (!address || address.origin !== 'https://files.pythonhosted.org' || !/^\/packages\/[a-f0-9/]+\/[\w.-]+\.whl$/.test(address.pathname) || !address.pathname.endsWith(`/${wheel.filename}`)) return null;
  if (!/^[a-f0-9]{64}$/.test(wheel.digests?.sha256 || '')) return null;
  return { address: `${address.origin}${address.pathname}#sha256=${wheel.digests.sha256}`, ready: now - Date.parse(wheel.upload_time_iso_8601) >= DAY };
}

export function chooseRelease(releases, current, now) {
  let waiting = null;
  for (const version of Object.keys(releases || {}).filter(validVersion).sort((a, b) => compareVersions(b, a))) {
    if (compareVersions(version, current) <= 0) break;
    const wheel = findWheel('yt-dlp', version, releases[version], now);
    if (!wheel) continue;
    if (!wheel.ready) { waiting ||= version; continue; }
    return { release: { version, requirement: `yt-dlp[default] @ ${wheel.address}` }, waiting };
  }
  return { release: null, waiting };
}

export function scriptsVersion(requirements) {
  const lines = (Array.isArray(requirements) ? requirements : []).filter((line) => /^yt[-_.]dlp[-_.]ejs(?![\w.-])/i.test(line));
  if (!lines.length) return null;
  const versions = new Set(lines.map((line) => /^yt-dlp-ejs==(\d+(?:\.\d+){1,3})(?:\s*;.*)?$/.exec(line)?.[1]));
  if (versions.size !== 1 || versions.has(undefined)) throw new Error('unclear requirement');
  return [...versions][0];
}

function installProblem(error) {
  const line = String(error?.stderr || '').split('\n').find((text) => text.startsWith('ERROR:'));
  return line ? ` (${line.slice(6).replace(/\S*:\/\/\S*/g, '').replace(/\s+/g, ' ').trim().slice(0, 160)})` : '';
}

export function createYtDlpUpdater({
  builtIn = process.env.YT_DLP_PATH || 'yt-dlp', directory = process.env.YT_DLP_UPDATE_DIR || '/var/lib/yt-dlp', enabled = process.env.YT_DLP_AUTO_UPDATE !== 'false',
  run = execute, request = fetch, clock = Date.now, random = Math.random, schedule = setTimeout, log = console.log,
} = {}) {
  const versions = join(directory, 'versions'), temporary = join(directory, 'tmp'), stateFile = join(directory, 'state.json');
  const closing = new AbortController();
  let state = { active: null, previous: null, rejected: [] };
  let builtInVersion = null, ready = false, lastCheck = null, checking = null, selecting = null, timer = null;

  const folder = (version) => join(versions, version);
  const pathOf = (version) => version ? join(folder(version), 'bin', 'yt-dlp') : builtIn;
  const binary = () => pathOf(state.active);
  const activeVersion = () => state.active || builtInVersion;
  const say = (message) => log(`yt-dlp: ${message}`);

  async function versionOf(file) {
    try {
      const { stdout } = await run(file, ['--ignore-config', '--version'], { timeout: 30000, windowsHide: true, signal: closing.signal });
      const version = String(stdout).trim();
      return validVersion(version) ? version : null;
    } catch { return null; }
  }
  const starts = async (version) => {
    const found = await versionOf(pathOf(version));
    return !!found && compareVersions(found, version) === 0;
  };
  async function resolves(file) {
    try { await createYouTubeResolver({ binary: file, run, enabled: true, resolverUrl: '' })(PROBE_VIDEO, closing.signal); return true; }
    catch { return false; }
  }
  const passes = async (version) => await starts(version) && await resolves(pathOf(version));

  async function save(next) {
    await writeFile(`${stateFile}.tmp`, JSON.stringify(next));
    await rename(`${stateFile}.tmp`, stateFile);
    state = next;
  }
  async function load() {
    try {
      const saved = JSON.parse(await readFile(stateFile, 'utf8'));
      const known = (value) => validVersion(value) ? value : null;
      state = { active: known(saved.active), previous: known(saved.previous), rejected: Array.isArray(saved.rejected) ? saved.rejected.filter(validVersion) : [] };
    } catch {}
  }
  async function clean() {
    try {
      await rm(temporary, { recursive: true, force: true });
      for (const name of await readdir(versions)) if (![state.active, state.previous].includes(name)) await rm(join(versions, name), { recursive: true, force: true });
    } catch { say('old versions could not be removed'); }
  }
  function select() {
    selecting ||= (async () => {
      const before = state;
      const accepted = [before.active, before.previous].filter((version) => version && compareVersions(version, builtInVersion) > 0);
      while (accepted.length && !await starts(accepted[0])) {
        if (closing.signal.aborted) return;
        say(`${accepted.shift()} no longer starts`);
      }
      if (state !== before) return;
      const next = { ...state, active: accepted[0] || null, previous: accepted[1] || null };
      if (next.active === state.active && next.previous === state.previous) return;
      try { await save(next); } catch { state = next; }
      say(`using ${state.active || `the built-in ${builtInVersion || 'version'}`}`);
    })().finally(() => { selecting = null; });
    return selecting;
  }

  async function install({ version, requirements }) {
    await rm(folder(version), { recursive: true, force: true });
    await mkdir(temporary, { recursive: true });
    const tools = dirname(builtIn), wheels = join(dirname(tools), 'wheels'), python = join(folder(version), 'bin', 'python');
    const options = { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, signal: closing.signal, env: { ...process.env, TMPDIR: temporary } };
    await run(join(tools, 'python'), ['-m', 'venv', '--without-pip', folder(version)], options);
    await run(join(tools, 'pip'), ['--python', python, 'install', '--no-cache-dir', '--only-binary', ':all:', '--no-input', '--disable-pip-version-check', '--quiet', '--no-index', '--find-links', wheels, ...requirements], options);
  }

  async function ask(path) {
    const response = await request(`https://pypi.org/pypi/${path}/json`, { signal: AbortSignal.any([closing.signal, AbortSignal.timeout(30000)]) });
    if (!response.ok) throw new Error('unavailable');
    return response.json();
  }
  async function update() {
    let release, waiting;
    try {
      ({ release, waiting } = chooseRelease((await ask('yt-dlp')).releases, activeVersion(), clock()));
    } catch { say('could not ask for the latest version, trying again tomorrow'); return { result: 'check-failed' }; }
    if (!release) return waiting ? { result: 'too-new', version: waiting } : { result: 'current' };
    const { version } = release;
    if (state.rejected.includes(version)) return { result: 'rejected', version };
    const current = activeVersion() || 'the built-in version', requirements = [release.requirement];
    try {
      const scripts = scriptsVersion((await ask(`yt-dlp/${version}`)).info?.requires_dist);
      const wheel = scripts && findWheel('yt-dlp-ejs', scripts, (await ask(`yt-dlp-ejs/${scripts}`)).urls, clock());
      if (scripts && !wheel) throw new Error('no safe file');
      if (wheel && !wheel.ready) return { result: 'too-new', version };
      if (wheel) requirements.push(`yt-dlp-ejs @ ${wheel.address}`);
    } catch { say(`the parts of ${version} could not be checked, keeping ${current}`); return { result: 'check-failed', version }; }
    try { await install({ version, requirements }); }
    catch (error) { say(`${version} could not be installed, keeping ${current}${installProblem(error)}`); return { result: 'install-failed', version }; }
    if (!await passes(version)) {
      if (!await resolves(binary())) { say(`${version} could not be tested because ${current} cannot reach YouTube either, trying again tomorrow`); return { result: 'untested', version }; }
      if (!await passes(version)) {
        if (closing.signal.aborted) return { result: 'untested', version };
        await save({ ...state, rejected: [...state.rejected, version].slice(-20) });
        say(`${version} failed its test, keeping ${current}`);
        return { result: 'rejected', version };
      }
    }
    await save({ active: version, previous: state.active, rejected: state.rejected.filter((item) => compareVersions(item, version) > 0) });
    say(`updated from ${current} to ${version}`);
    return { result: 'updated', version };
  }
  function check() {
    checking ||= (async () => {
      let outcome;
      try { outcome = await update(); }
      catch { say('the update could not be saved, trying again tomorrow'); outcome = { result: 'check-failed' }; }
      if (!closing.signal.aborted) await clean();
      lastCheck = { at: new Date(clock()).toISOString(), ...outcome };
      return lastCheck;
    })().finally(() => { checking = null; });
    return checking;
  }
  function plan(delay) {
    if (closing.signal.aborted) return;
    timer = schedule(async () => { await check(); plan(DAY + random() * DAY / 24); }, delay);
    timer?.unref?.();
  }

  return {
    binary, check,
    async start() {
      builtInVersion = await versionOf(builtIn);
      if (!enabled) { say('automatic updates are off'); return; }
      try {
        await mkdir(versions).catch((error) => { if (error.code !== 'EEXIST') throw error; });
        await writeFile(`${stateFile}.tmp`, '');
        await rm(`${stateFile}.tmp`);
      } catch { say('automatic updates are off because the update folder is missing or not writable'); return; }
      await load();
      await select();
      await clean();
      ready = true;
      plan(60000 + random() * 9 * 60000);
    },
    async run(file, args, options) {
      try { return await run(file, args, options); }
      catch (error) {
        if (options?.signal?.aborted || file === builtIn || await versionOf(file)) throw error;
        if (file === binary()) await select();
        if (file === binary()) throw error;
        return run(binary(), args, options);
      }
    },
    status: () => ({ version: activeVersion(), source: state.active ? 'updated' : 'built-in', autoUpdate: ready, lastCheck }),
    stop() { clearTimeout(timer); closing.abort(); },
  };
}
