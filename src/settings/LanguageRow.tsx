import { ChevronsUpDown, Languages } from 'lucide-react';
import { languageName } from '../online-subtitles';

const COMMON = ['en', 'nl', 'de', 'fr', 'es', 'it', 'tr', 'pl', 'ar'];
const MAX_LANGUAGES = 10;
const OTHERS = 'af sq hy az-az eu be bn bs bg my ca zh-cn zh-tw hr cs da et fi gl ka el he hi hu is id ga ja kn kk km ko ku lv lt mk ms ml mr mn ne no fa pt-pt pt-br ro ru sr si sk sl so sw sv ta te th uk ur uz vi cy'.split(' ');

export default function LanguageRow({ value, disabled, onChange }: { value: string[]; disabled: boolean; onChange: (value: string[]) => void }) {
  const chips = [...new Set([...COMMON, ...value])];
  const others = OTHERS.filter(code => !chips.includes(code)).map(code => [code, languageName(code)] as const).sort((a, b) => a[1].localeCompare(b[1]));
  const full = value.length >= MAX_LANGUAGES;
  const toggle = (code: string) => {
    if (!value.includes(code)) onChange([...value, code]);
    else if (value.length > 1) onChange(value.filter(x => x !== code));
  };
  return <div className="tp-li st-langs">
    <span className="st-icon" aria-hidden="true"><Languages /></span>
    <div className="grow"><b>Search languages</b><span>Pick one or more. Results follow the order you pick them in.</span>
      <div className="st-chips" role="group" aria-label="Subtitle languages">
        {chips.map(code => {
          const place = value.indexOf(code), on = place >= 0;
          return <button key={code} type="button" className="tp-chip" aria-pressed={on} aria-label={on ? `${languageName(code)}, choice ${place + 1}` : languageName(code)}
            disabled={disabled || (!on && full)} onClick={() => toggle(code)}>{languageName(code)}{on && value.length > 1 && <i aria-hidden="true">{place + 1}</i>}</button>;
        })}
        <span className="st-pill"><select aria-label="Add another language" value="" disabled={disabled || full} onChange={e => toggle(e.target.value)}>
          <option value="" disabled>More languages</option>
          {others.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>More<ChevronsUpDown aria-hidden="true" /></span>
      </div>
    </div>
  </div>;
}
