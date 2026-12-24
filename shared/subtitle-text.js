const encodings = {
  'windows-1250': 'cs cze ces czech pl pol polish hu hun hungarian sk slo slk slovak sl slv slovenian hr hrv croatian bs bos bosnian ro rum ron romanian sq alb sqi albanian',
  'windows-1251': 'ru rus russian uk ukr ukrainian bg bul bulgarian be bel belarusian mk mac mkd macedonian sr srp scc serbian',
  'windows-1252': 'is ice isl icelandic fo fao faroese',
  'windows-1253': 'el gre ell greek',
  'windows-1255': 'he heb iw hebrew',
  'windows-1256': 'ar ara arabic fa per fas persian farsi ur urd urdu',
  'windows-1257': 'lt lit lithuanian lv lav latvian et est estonian',
  'windows-1258': 'vi vie vietnamese',
  'windows-874': 'th tha thai',
  gb18030: 'zh chi zho zhs ze chinese',
  big5: 'zht',
  shift_jis: 'ja jpn japanese',
  'euc-kr': 'ko kor korean',
};
const byLanguage = new Map(Object.entries(encodings).flatMap(([encoding, names]) => names.split(' ').map(name => [name, encoding])));
const latin = new Set(['windows-1250', 'windows-1252', 'windows-1257', 'windows-1258']);
const commonLetters = {
  'windows-1251': 'оеаинтсрвл',
  'windows-1253': 'αοιετσνηυρ',
  'windows-1255': 'יוהלארתבמש',
  'windows-1256': 'اليونمرتبه',
};

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
const decode = (encoding, bytes) => new TextDecoder(encoding).decode(bytes);

function utf16WithoutMark(bytes) {
  const sample = bytes.subarray(0, 2000), half = sample.length / 2;
  if (half < 8) return null;
  let even = 0, odd = 0;
  for (let i = 0; i < sample.length; i++) if (!sample[i]) i % 2 ? odd++ : even++;
  if (odd > half * 0.3 && even < half * 0.05) return 'utf-16le';
  if (even > half * 0.3 && odd < half * 0.05) return 'utf-16be';
  return null;
}

function damagedUtf8(bytes) {
  const text = decode('utf-8', bytes);
  let good = 0, bad = 0;
  for (const char of text) {
    if (char === '\ufffd') bad++;
    else if (char > '\u007f') good++;
  }
  return good >= 10 && good > bad * 10 ? text : null;
}

function mostlyForeignScript(bytes) {
  let high = 0, letters = 0;
  for (const byte of bytes) {
    if (byte > 0x7f) high++;
    else if ((byte | 32) >= 97 && (byte | 32) <= 122) letters++;
  }
  return high > (high + letters) * 0.5;
}

function likelyScript(bytes) {
  let best = null, most = 0;
  for (const [encoding, common] of Object.entries(commonLetters)) {
    let hits = 0;
    for (const char of decode(encoding, bytes).toLowerCase()) if (common.includes(char)) hits++;
    if (hits > most) { best = encoding; most = hits; }
  }
  return best;
}

function olderEncoding(bytes, language) {
  const name = String(language || '').trim().toLowerCase();
  const known = byLanguage.get(name) || byLanguage.get(name.split(/[-_ ]/)[0]);
  if (latin.has(known)) return known;
  if (!mostlyForeignScript(bytes)) return 'windows-1254';
  return known || likelyScript(bytes) || 'windows-1254';
}

function decodeSubtitle(bytes, language) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decode('utf-16le', bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decode('utf-16be', bytes);
  const wide = utf16WithoutMark(bytes);
  if (wide) return decode(wide, bytes);
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return damagedUtf8(bytes) ?? decode(olderEncoding(bytes, language), bytes);
  }
}

const byteOf = new Map();
for (let byte = 0; byte < 256; byte++) {
  byteOf.set(String.fromCharCode(byte), byte);
  byteOf.set(decode('windows-1252', Uint8Array.of(byte)), byte);
}

function plausible(char) {
  const code = char.codePointAt(0);
  return (code >= 0x80 && code <= 0x24f) || (code >= 0x370 && code <= 0x52f) || (code >= 0x590 && code <= 0x6ff)
    || (code >= 0x1e00 && code <= 0x206f) || (code >= 0x20a0 && code <= 0x20cf) || (code >= 0x2100 && code <= 0x21ff)
    || (code >= 0x2600 && code <= 0x27bf) || (code >= 0x3000 && code <= 0x30ff) || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xac00 && code <= 0xd7af) || code >= 0x1f000;
}

function garbledCharacter(text, index) {
  const lead = byteOf.get(text[index]);
  const length = lead >= 0xc2 && lead <= 0xdf ? 2 : lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
  if (!length || index + length > text.length) return null;
  // Worked out by hand: a decoder that throws for every wrong character takes seconds on a damaged file.
  let code = lead & (length === 2 ? 0x1f : length === 3 ? 0x0f : 0x07);
  for (let i = 1; i < length; i++) {
    const byte = byteOf.get(text[index + i]);
    if (!(byte >= 0x80 && byte <= 0xbf)) return null;
    code = code << 6 | byte & 0x3f;
  }
  if (length === 3 && code < 0x800 || length === 4 && (code < 0x10000 || code > 0x10ffff)) return null;
  const char = String.fromCodePoint(code);
  return plausible(char) ? { char, length } : null;
}

export function repairGarbledText(text) {
  for (let pass = 0; pass < 2; pass++) {
    let repaired = 0, output = '';
    for (let index = 0; index < text.length;) {
      const found = garbledCharacter(text, index);
      output += found ? found.char : text[index];
      index += found ? found.length : 1;
      if (found) repaired++;
    }
    if (repaired < 2) return text;
    text = output;
  }
  return text;
}

export function subtitleText(data, language) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  return repairGarbledText(decodeSubtitle(bytes, language).replace(/^\ufeff/, ''));
}

export function subtitleFileLanguage(name) {
  return /[._-]([a-z]{2,12})\.(?:srt|vtt)$/i.exec(name)?.[1].toLowerCase() || '';
}
