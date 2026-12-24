import type { PlayerSubtitleCue } from '@canvas-stream-player/contracts';

export type EmbeddedSubtitleTrack = {
  id: string;
  number: number;
  language: string | null;
  name: string | null;
  codec: 'srt' | 'ass' | 'webvtt';
  default: boolean;
  forced: boolean;
  hearingImpaired: boolean;
};
export type MatroskaHeader = { timestampScale: number; tracks: EmbeddedSubtitleTrack[] };

const ID = {
  EBML: 0x1a45dfa3, Segment: 0x18538067, Info: 0x1549a966, TimestampScale: 0x2ad7b1, Tracks: 0x1654ae6b,
  TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, Language: 0x22b59c, LanguageBCP47: 0x22b59d,
  Name: 0x536e, FlagDefault: 0x88, FlagForced: 0x55aa, FlagEnabled: 0xb9, FlagHearingImpaired: 0x55ab,
  Cluster: 0x1f43b675, Timestamp: 0xe7, SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, BlockDuration: 0x9b,
} as const;
const CODECS: Record<string, EmbeddedSubtitleTrack['codec']> = { 'S_TEXT/UTF8': 'srt', 'S_TEXT/ASCII': 'srt', 'S_TEXT/ASS': 'ass', 'S_TEXT/SSA': 'ass', 'S_TEXT/WEBVTT': 'webvtt' };
const UNKNOWN_SIZE = -1;
const decoder = new TextDecoder();

function readId(bytes: Uint8Array, at: number): { value: number; length: number } | null {
  const first = bytes[at];
  if (first === undefined) return null;
  const length = first >= 0x80 ? 1 : first >= 0x40 ? 2 : first >= 0x20 ? 3 : first >= 0x10 ? 4 : 0;
  if (!length || at + length > bytes.length) return null;
  let value = 0;
  for (let i = 0; i < length; i++) value = value * 256 + bytes[at + i];
  return { value, length };
}
function readSize(bytes: Uint8Array, at: number): { value: number; length: number } | null {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (length > 8 || at + length > bytes.length) return null;
  let value = first & (0xff >> length), allOnes = value === (0xff >> length);
  for (let i = 1; i < length; i++) { value = value * 256 + bytes[at + i]; if (bytes[at + i] !== 0xff) allOnes = false; }
  return { value: allOnes ? UNKNOWN_SIZE : value, length };
}
function readUint(bytes: Uint8Array, at: number, size: number) {
  let value = 0;
  for (let i = 0; i < size; i++) value = value * 256 + bytes[at + i];
  return value;
}
const readString = (bytes: Uint8Array, at: number, size: number) => decoder.decode(bytes.subarray(at, at + size)).replace(/\0+$/, '');

function* children(bytes: Uint8Array, start: number, end: number) {
  let at = start;
  while (at < end) {
    const id = readId(bytes, at); if (!id) return;
    const size = readSize(bytes, at + id.length); if (!size) return;
    const data = at + id.length + size.length;
    const stop = size.value === UNKNOWN_SIZE ? end : Math.min(end, data + size.value);
    yield { id: id.value, data, end: stop, complete: size.value !== UNKNOWN_SIZE && data + size.value <= end };
    at = stop;
  }
}

export function parseMatroskaHeader(bytes: Uint8Array): MatroskaHeader | null {
  if (readId(bytes, 0)?.value !== ID.EBML) return null;
  let timestampScale = 1_000_000;
  const tracks: EmbeddedSubtitleTrack[] = [];
  let sawTracks = false;
  for (const top of children(bytes, 0, bytes.length)) {
    if (top.id !== ID.Segment) continue;
    for (const element of children(bytes, top.data, top.end)) {
      if (element.id === ID.Cluster) break;
      if (element.id === ID.Info) for (const field of children(bytes, element.data, element.end))
        if (field.id === ID.TimestampScale) timestampScale = readUint(bytes, field.data, field.end - field.data) || timestampScale;
      if (element.id === ID.Tracks && element.complete) {
        sawTracks = true;
        for (const entry of children(bytes, element.data, element.end)) {
          if (entry.id !== ID.TrackEntry) continue;
          let number = 0, type = 0, codec = '', language = 'eng', bcp47 = '', name = '', isDefault = true, forced = false, enabled = true, hearingImpaired = false;
          for (const field of children(bytes, entry.data, entry.end)) {
            const size = field.end - field.data;
            if (field.id === ID.TrackNumber) number = readUint(bytes, field.data, size);
            else if (field.id === ID.TrackType) type = readUint(bytes, field.data, size);
            else if (field.id === ID.CodecID) codec = readString(bytes, field.data, size);
            else if (field.id === ID.Language) language = readString(bytes, field.data, size);
            else if (field.id === ID.LanguageBCP47) bcp47 = readString(bytes, field.data, size);
            else if (field.id === ID.Name) name = readString(bytes, field.data, size).slice(0, 200);
            else if (field.id === ID.FlagDefault) isDefault = readUint(bytes, field.data, size) === 1;
            else if (field.id === ID.FlagForced) forced = readUint(bytes, field.data, size) === 1;
            else if (field.id === ID.FlagEnabled) enabled = readUint(bytes, field.data, size) === 1;
            else if (field.id === ID.FlagHearingImpaired) hearingImpaired = readUint(bytes, field.data, size) === 1;
          }
          const kind = CODECS[codec];
          if (type !== 0x11 || !kind || !number || !enabled) continue;
          const lang = (bcp47 || language || '').trim();
          tracks.push({
            id: `embedded-${number}`, number, codec: kind, name: name || null,
            language: lang && lang !== 'und' ? lang : null, default: isDefault, forced,
            hearingImpaired: hearingImpaired || /\b(sdh|cc|hearing|hi)\b/i.test(name),
          });
        }
      }
    }
    break;
  }
  return sawTracks ? { timestampScale, tracks } : null;
}

export function blockText(payload: string, codec: EmbeddedSubtitleTrack['codec']) {
  let value = payload;
  if (codec === 'ass') {
    const parts = value.split(',');
    value = parts.length >= 9 ? parts.slice(8).join(',') : value;
    if (/\{[^}]*\\p[1-9]/.test(value)) return '';
    value = value.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ');
  } else value = value.replace(/<\/?(?:i|b|u|font|c)(?:\s[^>]*)?>/gi, '').replace(/\{\\[^}]*\}/g, '');
  return value.replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean).join('\n').slice(0, 8000);
}

type CueSink = (trackNumber: number, startSeconds: number, durationSeconds: number | null, payload: Uint8Array) => void;

const MAX_RESUME_OVERLAP = 1024 * 1024;

export class ClusterScanner {
  private pending = new Uint8Array(0);
  private base: number;
  private skipTo: number;
  private state: 'sync' | 'top' | 'cluster' = 'sync';
  private clusterEnd = Infinity;
  private clusterTime = 0;
  private group: { end: number; track: number; time: number; duration: number | null; payload: Uint8Array | null } | null = null;
  constructor(private wanted: (track: number) => boolean, private timestampScale: number, private sink: CueSink, startPosition = 0) {
    this.base = startPosition;
    this.skipTo = startPosition;
  }

  get position() { return this.base + this.pending.length; }

  canContinueFrom(start: number) {
    const end = this.position;
    if (start <= end) return end - start <= MAX_RESUME_OVERLAP;
    return this.pending.length === 0 && this.state !== 'sync' && start <= this.skipTo;
  }

  continueFrom(start: number) {
    const end = this.position;
    if (start <= end) return end - start;
    this.base = start;
    return 0;
  }

  push(chunk: Uint8Array) {
    let bytes = chunk, base = this.base + this.pending.length;
    if (this.pending.length) {
      const joined = new Uint8Array(this.pending.length + chunk.length);
      joined.set(this.pending); joined.set(chunk, this.pending.length);
      bytes = joined; base = this.base;
    }
    let at = Math.max(0, this.skipTo - base);
    for (let guard = 0; guard < 200000 && at < bytes.length; guard++) {
      const next = this.step(bytes, at, base + at);
      if (next === null) break;
      at = next;
      if (this.skipTo > base + at) at = Math.min(bytes.length, this.skipTo - base);
    }
    const end = base + bytes.length;
    if (at >= bytes.length) { this.pending = new Uint8Array(0); this.base = end; return; }
    if (bytes.length - at > 256 * 1024) { this.state = 'sync'; this.pending = new Uint8Array(0); this.base = end; return; }
    this.pending = bytes.slice(at); this.base = base + at;
  }

  private settle(position: number) {
    if (this.group && position >= this.group.end) {
      const group = this.group; this.group = null;
      if (group.payload) this.sink(group.track, group.time, group.duration, group.payload);
    }
    if (this.state === 'cluster' && position >= this.clusterEnd) this.state = 'top';
  }

  private step(bytes: Uint8Array, at: number, position: number): number | null {
    this.settle(position);
    if (this.state === 'sync') {
      for (let i = at; i + 4 <= bytes.length; i++) {
        if (bytes[i] !== 0x1f || bytes[i + 1] !== 0x43 || bytes[i + 2] !== 0xb6 || bytes[i + 3] !== 0x75) continue;
        if (i + 20 > bytes.length) return i === at ? null : i;
        const size = readSize(bytes, i + 4);
        if (!size) continue;
        let first = i + 4 + size.length;
        if (bytes[first] === 0xbf && bytes[first + 1] === 0x84) first += 6;
        if (bytes[first] !== 0xe7) continue;
        this.state = 'top';
        return i;
      }
      return Math.max(at, bytes.length - 3) === at ? null : Math.max(at, bytes.length - 3);
    }
    if (bytes.length - at < 12) {
      const id = readId(bytes, at), size = id && readSize(bytes, at + id.length);
      if (!id || !size) return null;
    }
    const id = readId(bytes, at);
    const size = id && readSize(bytes, at + id.length);
    if (!id || !size) { this.state = 'sync'; this.group = null; return at + 1; }
    const data = at + id.length + size.length, dataPosition = position + id.length + size.length;
    const known = size.value !== UNKNOWN_SIZE;
    if (id.value === ID.Cluster) {
      this.state = 'cluster'; this.group = null;
      this.clusterEnd = known ? dataPosition + size.value : Infinity;
      return data;
    }
    if (this.state === 'top') {
      if (!known) { this.state = 'sync'; return data; }
      this.skipTo = dataPosition + size.value;
      return data;
    }
    if (!known) { this.state = 'sync'; this.group = null; return data; }
    const whole = data + size.value;
    if (id.value === ID.BlockGroup) {
      this.group = { end: dataPosition + size.value, track: 0, time: 0, duration: null, payload: null };
      return data;
    }
    if (id.value === ID.Timestamp || id.value === ID.BlockDuration) {
      if (whole > bytes.length) return null;
      const value = readUint(bytes, data, size.value);
      if (id.value === ID.Timestamp) this.clusterTime = value;
      else if (this.group) this.group.duration = value * this.timestampScale / 1e9;
      return whole;
    }
    if (id.value === ID.SimpleBlock || id.value === ID.Block) {
      const track = readSize(bytes, data);
      if (!track) return data + 8 > bytes.length ? null : (this.state = 'sync', at + 1);
      if (!this.wanted(track.value) || size.value > 64 * 1024) { this.skipTo = dataPosition + size.value; return data; }
      if (whole > bytes.length) return null;
      const header = data + track.length;
      const relative = ((bytes[header] << 8) | bytes[header + 1]) << 16 >> 16;
      const laced = (bytes[header + 2] & 0x06) !== 0;
      const payload = bytes.slice(header + 3, whole);
      const time = (this.clusterTime + relative) * this.timestampScale / 1e9;
      if (laced) {  }
      else if (id.value === ID.Block && this.group) Object.assign(this.group, { track: track.value, time, payload });
      else this.sink(track.value, time, null, payload);
      return whole;
    }
    this.skipTo = dataPosition + size.value;
    return data;
  }
}

export class ScannerPool {
  private entries: { scanner: ClusterScanner; owner: object }[] = [];
  constructor(private wanted: (track: number) => boolean, private timestampScale: number, private sink: CueSink, private limit = 8) {}

  open(start: number): (chunk: Uint8Array) => void {
    const owner = {};
    let skip = 0;
    let entry = this.entries.find(candidate => candidate.scanner.canContinueFrom(start));
    if (entry) {
      skip = entry.scanner.continueFrom(start);
      entry.owner = owner;
      this.entries.splice(this.entries.indexOf(entry), 1);
    } else entry = { scanner: new ClusterScanner(this.wanted, this.timestampScale, this.sink, start), owner };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    const current = entry;
    return chunk => {
      if (current.owner !== owner) return;
      if (skip) {
        if (chunk.length <= skip) { skip -= chunk.length; return; }
        chunk = chunk.subarray(skip); skip = 0;
      }
      current.scanner.push(chunk);
    };
  }
}

export class EmbeddedCueStore {
  private cues = new Map<number, Map<string, PlayerSubtitleCue>>();
  private sorted = new Map<number, PlayerSubtitleCue[]>();
  private listeners = new Set<() => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(public readonly header: MatroskaHeader) {}

  add: CueSink = (trackNumber, start, duration, payload) => {
    const track = this.header.tracks.find(candidate => candidate.number === trackNumber);
    if (!track || !(start >= 0)) return;
    const text = blockText(decoder.decode(payload), track.codec);
    if (!text) return;
    const key = `${Math.round(start * 1000)}:${text}`;
    let map = this.cues.get(trackNumber);
    if (!map) { map = new Map(); this.cues.set(trackNumber, map); }
    if (map.has(key) || map.size >= 20000) return;
    map.set(key, { id: `${track.id}-${key.slice(0, 200)}`, startSeconds: start, endSeconds: start + (duration && duration > 0 ? Math.min(duration, 30) : 4), text });
    this.sorted.delete(trackNumber);
    if (this.notifyTimer === undefined) this.notifyTimer = setTimeout(() => { this.notifyTimer = undefined; for (const listener of this.listeners) listener(); }, 250);
  };

  cuesFor(trackNumber: number): PlayerSubtitleCue[] {
    let list = this.sorted.get(trackNumber);
    if (!list) {
      list = [...(this.cues.get(trackNumber)?.values() || [])].sort((a, b) => a.startSeconds - b.startSeconds);
      this.sorted.set(trackNumber, list);
    }
    return list;
  }
  count(trackNumber: number) { return this.cues.get(trackNumber)?.size || 0; }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  dispose() { clearTimeout(this.notifyTimer); this.listeners.clear(); }
}

const HEADER_BYTES = 1024 * 1024;
type ChunkObserver = (chunk: Uint8Array) => void;

export class EmbeddedSubtitles {
  store: EmbeddedCueStore | null = null;
  private pool: ScannerPool | null = null;
  private header = new Uint8Array(0);
  private finished = false;
  constructor(private onReady: (store: EmbeddedCueStore) => void = () => {}) {}

  observe(start: number): ChunkObserver {
    let position = start, push: ChunkObserver | null = null;
    return chunk => {
      const at = position;
      position += chunk.length;
      if (this.finished) return;
      try {
        if (!this.pool) {
          if (at !== this.header.length || !this.readHeader(chunk)) return;
          push = this.pool!.open(0);
          push(this.header);
          this.header = new Uint8Array(0);
          return;
        }
        push ??= this.pool.open(at);
        push(chunk);
      } catch { this.finished = true; }
    };
  }

  watch(response: Response): Response {
    if (this.finished || !response.body || ![200, 206].includes(response.status)) return response;
    const start = response.status === 206 ? Number(/^bytes (\d+)-/.exec(response.headers.get('content-range') || '')?.[1] ?? NaN) : 0;
    if (!Number.isFinite(start)) return response;
    const seen = this.observe(start);
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { controller.enqueue(chunk); seen(chunk); } }));
    const watched = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    for (const key of ['url', 'redirected', 'type'] as const) Object.defineProperty(watched, key, { value: response[key] });
    return watched;
  }

  dispose() { this.finished = true; this.header = new Uint8Array(0); this.store?.dispose(); }

  private readHeader(chunk: Uint8Array) {
    const joined = new Uint8Array(this.header.length + chunk.length);
    joined.set(this.header); joined.set(chunk, this.header.length);
    this.header = joined;
    if (joined.length < 4) return false;
    const header = parseMatroskaHeader(joined);
    if (header?.tracks.length) {
      const wanted = new Set(header.tracks.map(track => track.number)), store = this.store = new EmbeddedCueStore(header);
      this.pool = new ScannerPool(track => wanted.has(track), header.timestampScale, store.add);
      this.onReady(store);
      return true;
    }
    if (header || joined[0] !== 0x1a || joined.length > HEADER_BYTES) { this.finished = true; this.header = new Uint8Array(0); }
    return false;
  }
}
