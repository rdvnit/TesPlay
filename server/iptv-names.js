import { scalarText } from './text.js';

const SYMBOLS = '#=*~_\\-–—•✦★|.';
const symbols = new RegExp(`^[${SYMBOLS}]{3}$`, 'u');
const prefix = /^\s*(?:[[(|]\s*([A-Z]{2,3}(?:[ -][A-Z0-9+]{1,4})?)\s*[\])|]|([A-Z]{2,3}(?:[ -][A-Z0-9+]{1,4})?)\s*\||([A-Z]{2}(?:[ -][A-Z0-9+]{1,4})?)\s*(?::|\s-|★))\s*/u;
const QUALITY = ['16K', '8K', '4K', 'UHD', 'FHD', 'HD', 'SD', 'HDR', 'HEVC', 'H265', 'H264', 'X265', '2160P', '1080P', '720P', '50FPS', '60FPS'];
const TAGS = new Set([...QUALITY, 'MULTI', 'MULTISUB', 'MULTI-SUB', 'VOSTFR', 'VOST', 'VF', 'VFF', 'VFQ', 'VO', 'SUB', 'SUBS', 'DUB', 'DUBBED', 'NL', 'EN', 'FR', 'DE', 'TR', 'ES', 'IT', 'DV', 'ATMOS', 'DOLBY', 'REMUX', 'BLURAY', 'WEB-DL', 'WEBRIP', 'NETFLIX', 'NF', 'AMZN', 'DSNP', 'HMAX', 'ATVP']);
const superscript = { ᴴ: 'H', ᴰ: 'D', ᵁ: 'U', ᶠ: 'F', ˢ: 'S', ᴿ: 'R', ᵂ: 'W' };

const tidied = /^(?![|:-])(?:[!-~]+ )*[!-~]*[!-9;-{}~](?<!-)$/;
const edge = /[\s|:\-–—•]/;
const trimEdges = text => {
  let start = 0, end = text.length;
  while (start < end && edge.test(text[start])) start++;
  while (end > start && edge.test(text[end - 1])) end--;
  return text.slice(start, end);
};
const tidy = text => tidied.test(text) ? text : trimEdges(text.replace(/[ᴴᴰᵁᶠˢᴿᵂ]+/gu, m => ' ' + [...m].map(c => superscript[c]).join(''))
  .replace(/\s+/g, ' '));
const isQuality = word => QUALITY.includes(word.toUpperCase());
const qualityPrefix = /^\s*[[(|]?\s*(16K|8K|4K|UHD|FHD|HD|SD|HEVC)\s*[\])|]\s*/i;
const RANK = ['16K', '8K', '4K', 'UHD', '2160P', 'FHD', '1080P', 'HD', '720P', 'SD'];

export function isSeparatorName(name) {
  const text = scalarText(name).trim();
  return symbols.test(text.slice(0, 3)) && symbols.test(text.slice(-3)) && !/[\n\r\u2028\u2029]/.test(text);
}

export function cleanName(name, type = 'live') {
  const original = tidy(scalarText(name));
  let text = original, kept = [];
  for (let i = 0; i < 3; i++) {
    const quality = qualityPrefix.exec(text);
    if (quality) { kept.push(quality[1]); text = text.slice(quality[0].length); continue; }
    const match = prefix.exec(text);
    if (!match) break;
    const label = match[1] || match[2] || match[3] || '';
    kept.push(...label.split(/[ -]/).filter(isQuality));
    text = text.slice(match[0].length);
  }
  let year;
  if (type !== 'live') {
    text = text.replace(/[[(]\s*((?:19|20)\d{2})\s*[\])]/g, (_, y) => { year ||= y; return ' '; }).replace(/\s{2,}/g, ' ')
      .replace(/[[(]\s*([A-Za-z0-9+\- ]{1,12})\s*[\])]/g, (raw, inner) => inner.split(/\s+/).every(w => TAGS.has(w.toUpperCase())) ? ' ' : raw);
    let words = tidy(text).split(' ');
    while (words.length > 1 && words.at(-1) === words.at(-1).toUpperCase() && TAGS.has(words.at(-1).toUpperCase())) words.pop();
    text = words.join(' ');
  } else {
    const words = tidy(text).split(' ');
    while (words.length > 1 && isQuality(words.at(-1))) kept.unshift(words.pop());
    const best = kept.map(w => w.toUpperCase()).sort((a, b) => (RANK.indexOf(a) + 100) % 100 - (RANK.indexOf(b) + 100) % 100)[0];
    text = [...words, ...(best ? [best] : [])].join(' ');
  }
  const title = tidy(text);
  return { title: title || original, ...(year ? { year } : {}) };
}
