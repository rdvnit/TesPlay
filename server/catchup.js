export function parseCatchupId(id) {
  const m = /^catchup:(.{1,200}):(\d{9,11}):(\d{9,11})$/.exec(String(id || ''));
  if (!m) return null;
  const start = Number(m[2]), end = Number(m[3]);
  return end > start && end - start <= 12 * 3600 ? { channelId: m[1], start, end } : null;
}

export function catchupAllowed({ start }, days, now = Date.now()) {
  return days > 0 && start * 1000 < now && start * 1000 >= now - days * 86400_000;
}

export function xtreamStart(seconds, timeZone) {
  let parts;
  try {
    parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(seconds * 1000)).map(p => [p.type, p.value]));
  } catch { return xtreamStart(seconds, 'UTC'); }
  return `${parts.year}-${parts.month}-${parts.day}:${parts.hour}-${parts.minute}`;
}

export function xtreamCatchupUrl(config, streamId, { start, end }, timeZone) {
  const u = new URL(config.url);
  const minutes = Math.ceil((end - start) / 60);
  u.pathname = u.pathname.replace(/\/?(?:player_api\.php)?$/, '/') +
    `timeshift/${encodeURIComponent(config.username)}/${encodeURIComponent(config.password)}/${minutes}/${xtreamStart(start, timeZone)}/${streamId}.ts`;
  u.search = '';
  return u.toString();
}

export function m3uCatchup(attributes) {
  const mode = String(attributes.catchup || attributes['catchup-type'] || (attributes.timeshift ? 'shift' : '')).toLowerCase();
  if (!['default', 'append', 'shift', 'flussonic', 'fs'].includes(mode)) return undefined;
  if ((mode === 'default' || mode === 'append') && !attributes['catchup-source']) return undefined;
  const days = Math.min(30, Number(attributes['catchup-days'] || attributes.timeshift) || 7);
  return { mode, source: attributes['catchup-source'], days };
}

const pad = n => String(n).padStart(2, '0');
export function fillCatchup(template, { start, end }, now = Date.now()) {
  const d = new Date(start * 1000), nowSeconds = Math.floor(now / 1000);
  const values = {
    utc: start, start, timestamp: nowSeconds, lutc: nowSeconds, now: nowSeconds, utcend: end, end, duration: end - start,
    Y: d.getUTCFullYear(), m: pad(d.getUTCMonth() + 1), d: pad(d.getUTCDate()), H: pad(d.getUTCHours()), M: pad(d.getUTCMinutes()), S: pad(d.getUTCSeconds()),
  };
  return template.replace(/\$?\{([A-Za-z]+)(?::(\d+))?\}/g, (raw, name, divisor) =>
    name in values ? String(divisor && Number(divisor) ? Math.floor(Number(values[name]) / Number(divisor)) : values[name]) : raw);
}

export function m3uCatchupUrl(entry, programme, now = Date.now()) {
  const { mode, source } = entry.catchup;
  if (mode === 'default') return new URL(fillCatchup(source, programme, now), entry.url).toString();
  if (mode === 'append') return entry.url + fillCatchup(source, programme, now);
  if (mode === 'shift') return entry.url + (entry.url.includes('?') ? '&' : '?') + fillCatchup('utc={utc}&lutc={lutc}', programme, now);
  const u = new URL(entry.url);
  if (/\/(?:index|video)\.m3u8$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/(index|video)\.m3u8$/, `/$1-${programme.start}-${programme.end - programme.start}.m3u8`);
  else u.pathname = u.pathname.replace(/\/mpegts$/, '') + `/timeshift_abs-${programme.start}.ts`;
  return u.toString();
}
