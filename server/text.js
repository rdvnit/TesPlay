export const scalarText = value => typeof value === 'string' ? value : value && Number.isFinite(value) ? String(value) : '';
// Stopping at the last closing mark keeps unclosed openers from each rescanning the rest of the text.
export function removeClosed(text, pattern, close) {
  const end = text.lastIndexOf(close) + 1;
  return end ? text.slice(0, end).replace(pattern, '') + text.slice(end) : text;
}
// Normalising a host is quadratic, so refuse one far longer than any DNS name before parsing it.
export function webUrl(value, base) {
  const text = String(value);
  if (text.length > 500 && /^(?:(?!data:)[a-z][a-z0-9+.-]*:[\\/]*|[\\/]{2,})[^\\/?#]{501}/i.test(text.replace(/^[\x00-\x20]+|[\t\r\n]/g, '')))
    throw new TypeError('Invalid URL');
  return new URL(text, base);
}
export function plainText(value) {
  const named={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' ',hellip:'…',ndash:'–',mdash:'—',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”'};
  return removeClosed(scalarText(value), /<[^>]*>/g, '>').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(raw,entity)=>{
    if(entity[0]!=='#') return named[entity.toLowerCase()] ?? raw;
    const code=parseInt(entity.slice(entity[1].toLowerCase()==='x'?2:1),entity[1].toLowerCase()==='x'?16:10);
    return code>0 && code<=0x10ffff && !(code>=0xd800 && code<=0xdfff)?String.fromCodePoint(code):raw;
  }).slice(0,12000);
}
export function mediaTime(value) {
  if(value==='' || !['string','number'].includes(typeof value))return undefined;
  const n=Number(value), time=new Date(Number.isFinite(n)?n*(n<1e12?1000:1):value).getTime();
  return Number.isFinite(time)?time:undefined;
}
export function mediaDate(value) {
  const time=mediaTime(value);
  return time===undefined?undefined:new Date(time).toISOString();
}
