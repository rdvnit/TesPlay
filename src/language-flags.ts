const twoLetter: Record<string, string> = {
  eng: 'en', dut: 'nl', nld: 'nl', ger: 'de', deu: 'de', fre: 'fr', fra: 'fr', spa: 'es', ita: 'it', por: 'pt', tur: 'tr', ara: 'ar', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh',
  rus: 'ru', pol: 'pl', swe: 'sv', dan: 'da', nor: 'no', nob: 'nb', fin: 'fi', gre: 'el', ell: 'el', heb: 'he', hin: 'hi', ces: 'cs', cze: 'cs', hun: 'hu', rum: 'ro', ron: 'ro',
  bul: 'bg', ukr: 'uk', hrv: 'hr', srp: 'sr', ind: 'id', tha: 'th', vie: 'vi', may: 'ms', msa: 'ms', per: 'fa', fas: 'fa', slo: 'sk', slk: 'sk', slv: 'sl', est: 'et', lav: 'lv', lit: 'lt', ice: 'is', isl: 'is',
};
const countryOf: Record<string, string> = {
  en: 'GB', nl: 'NL', de: 'DE', fr: 'FR', es: 'ES', it: 'IT', pt: 'PT', 'pt-br': 'BR', tr: 'TR', ar: 'SA', ja: 'JP', ko: 'KR', zh: 'CN', ru: 'RU', pl: 'PL', sv: 'SE', da: 'DK',
  no: 'NO', nb: 'NO', nn: 'NO', fi: 'FI', el: 'GR', he: 'IL', hi: 'IN', cs: 'CZ', hu: 'HU', ro: 'RO', bg: 'BG', uk: 'UA', hr: 'HR', sr: 'RS', id: 'ID', th: 'TH', vi: 'VN', ms: 'MY',
  fa: 'IR', sk: 'SK', sl: 'SI', et: 'EE', lv: 'LV', lt: 'LT', is: 'IS',
};
export function languageKey(code?: string | null): string {
  const value = String(code || '').trim().toLowerCase().replace('_', '-');
  if (!value) return 'und';
  if (value === 'pt-br' || value === 'pob') return 'pt-br';
  const base = value.split('-')[0];
  return twoLetter[base] || base;
}
export function languageFlag(code?: string | null): string {
  const country = countryOf[languageKey(code)];
  return country ? String.fromCodePoint(...[...country].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65)) : '';
}
export function languageLabel(code?: string | null): string {
  const key = languageKey(code);
  if (key === 'und') return 'Other';
  if (key === 'pt-br') return 'Brazilian Portuguese';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(key) || key; } catch { return key; }
}
