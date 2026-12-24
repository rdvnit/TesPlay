import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import { plainText, scalarText } from "./text.js";

const PAST = 7 * 86400_000, AHEAD = 4 * 86400_000;
const MAX_BYTES = 400 * 1024 * 1024;
const MAX_PENDING = 1_000_000;
const REFRESH = 6 * 3600_000, RETRY = 15 * 60_000;

const attr = (attributes, name) => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(attributes)?.[1]
  ?? new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`).exec(attributes)?.[1];
function* elements(text, name) {
  const open = `<${name}`, close = `</${name}>`;
  for (let at = 0; (at = text.indexOf(open, at)) >= 0;) {
    at += open.length;
    if (/\w/.test(text.charAt(at))) continue;
    const tagEnd = text.indexOf('>', at), end = tagEnd < 0 ? -1 : text.indexOf(close, tagEnd + 1);
    if (end < 0) return;
    yield [text.slice(at, tagEnd), text.slice(tagEnd + 1, end)];
    at = end + close.length;
  }
}
const endOf = (text, close) => { const at = text.lastIndexOf(close); return at < 0 ? 0 : at + close.length; };
const element = (body, name) => {
  const match = elements(body, name).next().value;
  return match ? plainText(match[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim() : '';
};

export function xmltvTime(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])?(\d{2})?(\d{2})?/.exec(String(value || '').trim());
  if (!m) return NaN;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const offset = m[7] ? (m[7] === '-' ? -1 : 1) * ((+m[8] || 0) * 60 + (+m[9] || 0)) * 60_000 : 0;
  return utc - offset;
}

export const channelKey = name => scalarText(name).toLowerCase()
  .replace(/\b(uhd|fhd|hd|sd|4k|8k|hevc|h265|backup|\+1)\b/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

export function m3uGuideUrls(text) {
  const header = String(text || '').replace(/^﻿/, '').split(/\r?\n/, 1)[0];
  if (!header.startsWith('#EXTM3U')) return [];
  const value = attr(header, 'url-tvg') || attr(header, 'x-tvg-url') || '';
  return [...new Set(value.split(/[,\s]+/).filter(u => /^https?:\/\//i.test(u)))].slice(0, 4);
}

export async function parseXmltv(stream, now = Date.now(), keep = null) {
  const from = now - PAST, to = now + AHEAD;
  const programmes = new Map(), names = new Map(), wanted = new Set();
  const decoder = new TextDecoder();
  let text = '', size = 0;
  const take = final => {
    const cut = final ? text.length : Math.max(endOf(text, '</programme>'), endOf(text, '</channel>'));
    if (!cut && !final) {
      const start = Math.max(text.lastIndexOf('<programme'), text.lastIndexOf('<channel'));
      if (start > 0) text = text.slice(start);
      if (start < 0 || text.length > MAX_PENDING) text = text.slice(-20);
      return;
    }
    const done = text.slice(0, cut);
    text = text.slice(cut);
    for (const [attributes, body] of elements(done, 'channel')) {
      const id = attr(attributes, 'id');
      if (!id) continue;
      for (const [, name] of elements(body, 'display-name')) {
        const key = channelKey(plainText(name));
        if (!key) continue;
        names.set(key, id.toLowerCase());
        if (keep?.names.has(key)) wanted.add(id.toLowerCase());
      }
      if (keep?.ids.has(id.toLowerCase()) || keep?.names.has(channelKey(id))) wanted.add(id.toLowerCase());
    }
    for (const [attributes, body] of elements(done, 'programme')) {
      const start = xmltvTime(attr(attributes, 'start')), end = xmltvTime(attr(attributes, 'stop'));
      const channel = attr(attributes, 'channel')?.toLowerCase();
      if (!channel || !(end > from) || !(start < to) || !(end > start) || keep && !wanted.has(channel) && !keep.ids.has(channel)) continue;
      const title = element(body, 'title');
      if (!title) continue;
      const list = programmes.get(channel) || [];
      list.push({ title, description: element(body, 'desc') || undefined, start, end });
      programmes.set(channel, list);
    }
  };
  const iterator = stream[Symbol.asyncIterator]();
  const head = await iterator.next();
  const bytes = (async function* () {
    if (head.done) return;
    yield head.value;
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value;
  })();
  let chunks = bytes;
  if (!head.done && head.value[0] === 0x1f && head.value[1] === 0x8b) {
    const packed = Readable.from(bytes), gunzip = createGunzip();
    packed.on('error', error => gunzip.destroy(error));
    chunks = packed.pipe(gunzip);
  }
  for await (const chunk of chunks) feed(chunk);
  function feed(chunk) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(new Error('The TV guide is too large.'), { status: 502 });
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_PENDING) take(false);
  }
  text += decoder.decode();
  take(true);
  for (const list of programmes.values()) list.sort((a, b) => a.start - b.start);
  return { programmes, names, loadedAt: now };
}

export function createGuideCache({ open, now = Date.now }) {
  const guides = new Map();
  async function load(url, keep) {
    const entry = guides.get(url) || { failures: 0 };
    guides.set(url, entry);
    if (keep) entry.keep = keep;
    entry.flight ??= (async () => {
      try {
        const response = await open(url);
        entry.guide = await parseXmltv(response, now(), entry.keep);
        entry.error = undefined; entry.failures = 0;
      } catch (error) {
        entry.error = error; entry.failures++;
      } finally {
        entry.at = now();
        entry.flight = undefined;
      }
    })();
    return entry.flight;
  }
  const stale = entry => {
    if (!entry?.at) return true;
    const age = now() - entry.at;
    if (entry.error) return age > Math.min(REFRESH, RETRY * 2 ** Math.max(0, entry.failures - 1));
    let last = 0;
    for (const list of entry.guide?.programmes.values() || []) last = Math.max(last, list.at(-1)?.end || 0);
    return age > REFRESH || last > 0 && last - now() < 12 * 3600_000 && age > 3600_000;
  };
  async function guide(url, keep) {
    const entry = guides.get(url);
    if (stale(entry)) {
      const flight = load(url, keep);
      if (!entry?.guide) await flight;
    }
    const current = guides.get(url);
    if (!current.guide && current.error) throw current.error;
    return current.guide;
  }
  async function programmes(urls, { epgId, name }, keep) {
    let lastError;
    for (const url of urls) {
      let g;
      try { g = await guide(url, keep); } catch (error) { lastError = error; continue; }
      const id = epgId && g.programmes.has(epgId.toLowerCase()) ? epgId.toLowerCase() : g.names.get(channelKey(epgId)) || g.names.get(channelKey(name));
      if (id && g.programmes.has(id)) return g.programmes.get(id);
    }
    if (lastError && !urls.some(url => guides.get(url)?.guide)) throw lastError;
    return undefined;
  }
  return { programmes, refresh: url => load(url) };
}
