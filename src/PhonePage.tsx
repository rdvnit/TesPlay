import { useState } from "react";
import type { ReactNode } from "react";
import { Car, ChevronLeft, Eye, EyeOff } from "lucide-react";
import { formatCode, isWebAddress } from "./phone-connect";
import type { Field } from "./phone-connect";
import "./phone.css";

export function Page({ code, bottom, children }: { code?: string | null; bottom?: ReactNode; children: ReactNode }) {
  return <div className="tp ph">
    <main className="ph-body">
      {code && <p className="cf-target"><Car aria-hidden="true" />Adding to your car<span className="cf-code mono" aria-label={`Setup code ${formatCode(code)}`}>{formatCode(code)}</span></p>}
      {children}
    </main>
    {bottom && <div className="ph-bottom">{bottom}</div>}
  </div>;
}

export function BackBar({ label, onBack }: { label: string; onBack: () => void }) {
  return <div className="ph-bar">
    <button className="tp-btn glass tp-round" type="button" aria-label={`Back to ${label}`} onClick={onBack}><ChevronLeft aria-hidden="true" /></button>
    <span aria-hidden="true">{label}</span>
  </div>;
}

export function FieldRow({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  const [shown, setShown] = useState(false);
  const id = `cf-${field.key}`;
  const secret = field.type === "password";
  const input = <input className="cf-in" id={id} value={value} onChange={event => onChange(event.target.value)}
    type={secret && !shown ? "password" : field.type === "url" ? "url" : "text"} inputMode={field.type === "url" ? "url" : undefined}
    autoComplete={field.autoComplete || "off"} autoCapitalize="none" autoCorrect="off" spellCheck={false}
    placeholder={field.placeholder} required={!field.optional} aria-invalid={field.type === "url" && !!value && !isWebAddress(value) ? true : undefined} />;
  return <div className="tp-li cf-row">
    <label htmlFor={id}>{field.label}</label>
    {secret ? <div className="cf-line">{input}
      <button className="cf-eye" type="button" aria-label={shown ? "Hide password" : "Show password"} aria-controls={id} onClick={() => setShown(!shown)}>
        {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </button>
    </div> : input}
  </div>;
}
