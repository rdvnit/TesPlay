import { useEffect, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { api, changePassword, errorMessage } from "./api";
import AuthScreen from "./Auth";
import useTheme from "./design/useTheme";
import { passwordProblem } from "./phone-connect";
import type { Field } from "./phone-connect";
import { FieldRow, Page } from "./PhonePage";
import type { Auth } from "./types";

const FIELDS: Field[] = [
  { key: "current", label: "Current password", type: "password", autoComplete: "current-password" },
  { key: "next", label: "New password", type: "password", autoComplete: "new-password", placeholder: "At least 12 characters" },
  { key: "repeat", label: "Repeat new password", type: "password", autoComplete: "new-password" },
];

export default function PhonePassword() {
  const { theme } = useTheme();
  const [auth, setAuth] = useState<Auth | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [signedOut, setSignedOut] = useState<number | null>(null);
  const signedIn = !!auth?.user;
  useEffect(() => { document.documentElement.dataset.theme = signedIn ? theme : "dark"; }, [signedIn, theme]);
  const load = () => api<Auth>("/auth/status").then(value => {
    if (!value.user) history.replaceState(null, "", "/account/password?phone=1");
    setAuth(value);
  }).catch(reason => setError(errorMessage(reason)));
  useEffect(() => { void load(); }, []);

  if (!auth) return <Page>{error ? <p className="ph-error" role="alert">{error}</p> : <p className="ph-wait" role="status"><LoaderCircle aria-hidden="true" />Checking your sign-in…</p>}</Page>;
  if (!auth.user) return <AuthScreen auth={auth} onAuth={setAuth} />;

  if (auth.scope === "remote") return <Page bottom={<button className="tp-btn primary ph-wide" type="button" disabled={busy}
    onClick={() => { setBusy(true); void api("/auth/logout", {}).then(load).catch(reason => setError(errorMessage(reason))).finally(() => setBusy(false)); }}>Sign In With Password</button>}>
    <h1 className="ph-h1">Change Password</h1>
    <p className="ph-lead">This phone is connected as a remote only, so it can't change the account password. Sign in on this phone with your username and password first. The remote connection ends when you do.</p>
    {error && <p className="ph-error" role="alert">{error}</p>}
  </Page>;

  if (signedOut !== null) return <Page bottom={<a className="tp-btn primary ph-wide" href="/">Done</a>}>
    <div className="dn-mark"><Check aria-hidden="true" /></div>
    <h1 className="ph-h1 ph-center">Password Changed</h1>
    <p className="dn-line">{signedOut === 0 ? "No other screens were signed in. This phone stays signed in."
      : `${signedOut === 1 ? "One other screen was" : `${signedOut} other screens were`} signed out, including the car if it was signed in. Sign in there again with the new password. This phone stays signed in.`}</p>
  </Page>;

  return <Page bottom={<button className="tp-btn primary ph-wide" type="submit" form="ph-password" disabled={busy}>{busy ? "Changing…" : "Change Password"}</button>}>
    <h1 className="ph-h1">Change Password</h1>
    <p className="ph-lead">Signed in as {auth.user.name || auth.user.username}. Other screens signed in to this account will be signed out.</p>
    <form id="ph-password" className="ph-form" noValidate onSubmit={event => {
      event.preventDefault();
      const problem = passwordProblem(values.current || "", values.next || "", values.repeat || "");
      if (problem) { setError(problem); return; }
      setBusy(true); setError("");
      changePassword(values.current, values.next).then(result => { setValues({}); setSignedOut(result.signedOut); })
        .catch(reason => setError(errorMessage(reason))).finally(() => setBusy(false));
    }}>
      <div className="tp-list ph-list">{FIELDS.map(field => <FieldRow key={field.key} field={field} value={values[field.key] || ""} onChange={value => setValues(v => ({ ...v, [field.key]: value }))} />)}</div>
      <p className="ph-foot">Use at least 12 characters.</p>
      {error && <p className="ph-error" role="alert">{error}</p>}
    </form>
  </Page>;
}
