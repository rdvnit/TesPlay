import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Check, LoaderCircle } from "lucide-react";
import { ApiError, errorMessage, phoneSetup } from "./api";
import type { PublicConnectionRef } from "./api";
import useTheme from "./design/useTheme";
import { FIELDS, SOURCE_LABEL, SOURCE_NAME, SOURCE_ORDER, buildSubmission, hostOf, normalizeCode, refusalFor } from "./phone-connect";
import { BackBar, FieldRow, Page } from "./PhonePage";
import ConnectorLogo from "./ConnectorLogo";
import type { Refusal, SourceType } from "./phone-connect";

type Peek = Awaited<ReturnType<typeof phoneSetup.peek>>;
type Stage = "loading" | "enter" | "form" | "plex" | "jellyfin" | "done" | "refused";
const POLL_MS = 2500;
const REFUSAL: Record<Refusal, string> = { gone: "This Code Can't Be Used", owner: "Owner Only", limited: "Too Many Tries" };

export default function PhoneConnect() {
  const { theme } = useTheme();
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const [code, setCode] = useState(() => normalizeCode(new URLSearchParams(location.search).get("c")));
  const [attempt, setAttempt] = useState(0);
  const [stage, setStage] = useState<Stage>(code ? "loading" : "enter");
  const [peek, setPeek] = useState<Peek | null>(null);
  const [refusal, setRefusal] = useState<{ kind: Refusal; message: string } | null>(null);
  const [type, setType] = useState<SourceType>("xtream");
  const [values, setValues] = useState<Record<string, string>>({});
  const [jellyfinManual, setJellyfinManual] = useState(false);
  const [quickConnect, setQuickConnect] = useState<{ code: string; url: string } | null>(null);
  const [plexServers, setPlexServers] = useState<{ id: string; name: string }[] | null>(null);
  const [done, setDone] = useState<{ connection: PublicConnectionRef; host: string } | null>(null);
  const [nextCode, setNextCode] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const fail = (reason: unknown) => {
    const kind = refusalFor(reason instanceof ApiError ? reason.status : undefined);
    if (kind) { setRefusal({ kind, message: errorMessage(reason) }); setStage("refused"); }
    else setError(errorMessage(reason));
  };
  const finish = (connection: PublicConnectionRef, host: string) => { setDone({ connection, host }); setStage("done"); };

  useEffect(() => {
    if (!code) { setStage("enter"); return; }
    let live = true;
    setStage("loading"); setError(""); setRefusal(null);
    phoneSetup.peek(code).then(value => {
      if (!live) return;
      if (!value.canAddConnections) {
        setRefusal({ kind: "owner", message: value.message || "Only the server owner can add media sources." });
        setStage("refused");
        return;
      }
      setPeek(value);
      const available = SOURCE_ORDER.filter(t => value.types.includes(t));
      setType(current => available.includes(current) ? current : available[0]);
      const plexReturn = new URLSearchParams(location.search).get("plex") === "1" && value.plexSignIn;
      setStage(plexReturn ? "plex" : "form");
    }).catch(reason => { if (live) { fail(reason); setStage(stage => stage === "loading" ? "enter" : stage); } });
    return () => { live = false; };
  }, [code, attempt]);

  useEffect(() => {
    if (!code || (stage !== "plex" || plexServers) && stage !== "jellyfin") return;
    let live = true, timer = 0;
    const check = async () => {
      try {
        const result = stage === "plex" ? await phoneSetup.plexCheck(code) : await phoneSetup.jellyfinCheck(code);
        if (!live) return;
        if (result.status === "done") finish(result.connection, stage === "jellyfin" ? hostOf(quickConnect?.url || "") : "");
        else if (result.status === "choose") setPlexServers(result.servers);
        else timer = window.setTimeout(check, POLL_MS);
      } catch (reason) {
        if (!live) return;
        if (reason instanceof ApiError) fail(reason); else timer = window.setTimeout(check, POLL_MS);
      }
    };
    timer = window.setTimeout(check, stage === "plex" ? 0 : POLL_MS);
    return () => { live = false; window.clearTimeout(timer); };
  }, [code, stage, plexServers, quickConnect]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await action(); } catch (reason) { fail(reason); } finally { setBusy(false); }
  };
  const backToForm = () => {
    setError(""); setPlexServers(null); setQuickConnect(null); setStage("form");
    history.replaceState(null, "", `/connect?c=${code}`);
  };
  const tryCode = (value: string) => {
    const next = normalizeCode(value);
    if (!next) { setError("Codes have 8 letters and numbers, as shown on the car."); return; }
    history.replaceState(null, "", `/connect?c=${next}`);
    setNextCode(false); setDone(null); setValues({}); setCode(next); setAttempt(n => n + 1);
  };

  const types = SOURCE_ORDER.filter(t => peek?.types.includes(t));
  const plexSignIn = type === "plex" && !!peek?.plexSignIn;
  const jellyfinQuick = type === "jellyfin" && !!peek?.jellyfinQuickConnect && !jellyfinManual;
  const fields = jellyfinQuick ? FIELDS.jellyfin.slice(0, 1) : plexSignIn ? [] : FIELDS[type];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!code) return;
    if (plexSignIn) return void run(async () => { location.assign((await phoneSetup.plexPin(code)).url); });
    const checked = buildSubmission(type, Object.fromEntries(fields.map(f => [f.key, values[`${type}.${f.key}`] || ""])), fields);
    if ("error" in checked) { setError(checked.error); return; }
    if (jellyfinQuick) return void run(async () => {
      const started = await phoneSetup.jellyfinQuickConnect(code, checked.config.url);
      setQuickConnect({ code: started.code, url: checked.config.url });
      setStage("jellyfin");
    });
    void run(async () => finish((await phoneSetup.submit(code, type, checked.config, checked.name)).connection, hostOf(checked.config.url)));
  };

  if (stage === "loading") return <Page><p className="ph-wait" role="status"><LoaderCircle aria-hidden="true" />Checking the code…</p></Page>;

  if (stage === "enter" || stage === "refused" || nextCode) {
    const title = nextCode ? "Add Another Source" : refusal ? REFUSAL[refusal.kind] : "Add a Source";
    const text = nextCode ? "Each code adds one source. On the car, show a new setup code, then scan it or type it here."
      : refusal?.kind === "gone" ? "It expired, was already used, or was typed wrong. Codes last 10 minutes and add one source each. Show a new code on the car, then scan it or type it here."
      : refusal ? refusal.message : "Type the setup code shown on the car's screen.";
    return <Page bottom={<button className="tp-btn primary ph-wide" type="submit" form="ph-code">Continue</button>}>
      <h1 className="ph-h1">{title}</h1>
      <p className="ph-lead">{text}</p>
      <form id="ph-code" className="ph-form" onSubmit={event => { event.preventDefault(); tryCode(String(new FormData(event.currentTarget).get("code") || "")); }}>
        <div className="tp-list ph-list">
          <div className="tp-li cf-row">
            <label htmlFor="ph-code-in">Setup code</label>
            <input className="cf-in mono" id="ph-code-in" name="code" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={9} placeholder="7KQ4 MX2P" />
          </div>
        </div>
        {error && <p className="ph-error" role="alert">{error}</p>}
      </form>
    </Page>;
  }

  if (stage === "done" && done) return <Page bottom={<div className="ph-btns">
    <button className="tp-btn primary" type="button" onClick={() => { setError(""); setNextCode(true); }}>Add Another Source</button>
    <a className="tp-btn glass" href="/">Done</a>
  </div>}>
    <div className="dn-mark"><Check aria-hidden="true" /></div>
    <h1 className="ph-h1 ph-center">The Car Has It</h1>
    <div className="tp-list ph-list dn-rows">
      <div className="tp-li"><div className="grow"><b>Source</b></div><span className="val">{SOURCE_NAME[done.connection.type as SourceType] || done.connection.type}</span></div>
      <div className="tp-li"><div className="grow"><b>Name</b></div><span className="val">{done.connection.name}</span></div>
      {done.host && <div className="tp-li"><div className="grow"><b>Server</b></div><span className="val">{done.host}</span></div>}
    </div>
    <p className="dn-line">Movies and Series show up on the car once the library loads.</p>
  </Page>;

  if (stage === "jellyfin" && quickConnect) return <Page bottom={<button className="tp-btn glass ph-wide" type="button" onClick={() => { setJellyfinManual(true); setValues(v => ({ ...v, "jellyfin.url": quickConnect.url })); backToForm(); }}>Use username and password instead</button>}>
    <BackBar label="Add a Source" onBack={backToForm} />
    <h1 className="ph-h1">Jellyfin</h1>
    <div className="tp-list ph-list ph-gap">
      <div className="tp-li"><div className="grow"><b>Server</b><span>{quickConnect.url}</span></div><Check className="qc-ok" role="img" aria-label="Reachable" /></div>
    </div>
    <section className="qc-card" aria-labelledby="qc-label">
      <p className="qc-label" id="qc-label">Quick Connect code</p>
      <p className="qc-code mono">{quickConnect.code.replace(/^(\d{3})(\d{3})$/, "$1 $2")}</p>
      <ol className="qc-steps">
        {["Open Jellyfin on any device", "Tap your profile picture, then Quick Connect", "Enter this code"].map((step, i) =>
          <li key={step}><span className="qc-num" aria-hidden="true">{i + 1}</span><span>{step}</span></li>)}
      </ol>
      {error ? <p className="ph-error qc-wait" role="alert">{error}</p> : <p className="qc-wait" role="status"><LoaderCircle aria-hidden="true" />Waiting for Jellyfin…</p>}
    </section>
  </Page>;

  if (stage === "plex") return <Page>
    <BackBar label="Add a Source" onBack={backToForm} />
    <h1 className="ph-h1">Plex</h1>
    {plexServers ? <>
      <p className="ph-lead">Choose the Plex server the car should use.</p>
      <div className="tp-list ph-list ph-gap" role="group" aria-label="Plex servers">
        {plexServers.map(server => <button key={server.id} type="button" className="tp-li" disabled={busy}
          onClick={() => void run(async () => finish((await phoneSetup.plexServer(code!, server.id)).connection, ""))}>
          <div className="grow"><b>{server.name}</b></div>
        </button>)}
      </div>
    </> : !error && <p className="ph-wait" role="status"><LoaderCircle aria-hidden="true" />Waiting for Plex…</p>}
    {error && <p className="ph-error" role="alert">{error}</p>}
  </Page>;

  return <Page code={code} bottom={<>
    <button className="tp-btn primary ph-wide" type="submit" form="ph-source" disabled={busy}>
      {busy ? "Sending…" : plexSignIn ? "Sign in with Plex" : jellyfinQuick ? "Continue" : "Send to Car"}
    </button>
    {type === "jellyfin" && peek?.jellyfinQuickConnect && <button className="tp-btn glass ph-wide" type="button" onClick={() => { setError(""); setJellyfinManual(!jellyfinManual); }}>
      {jellyfinManual ? "Use Quick Connect instead" : "Use username and password instead"}
    </button>}
    <p className="ph-quiet">{plexSignIn || jellyfinQuick ? "Plex and Jellyfin sign in on their own pages and bring you back here." : "Your login is stored encrypted on your TesPlay server and never shown on the car."}</p>
  </>}>
    <h1 className="ph-h1">Add a Source</h1>
    {types.length > 1 && <div className="tp-chips ph-seg" role="group" aria-label="Source type">
      {types.map(t => <button key={t} type="button" className="tp-chip" aria-pressed={t === type} onClick={() => { setType(t); setError(""); }}><ConnectorLogo type={t} />{SOURCE_LABEL[t]}</button>)}
    </div>}
    <form id="ph-source" className="ph-form" onSubmit={submit} noValidate>
      {plexSignIn
        ? <p className="ph-lead">Sign in on plex.tv. Plex sends you back here to pick a server.</p>
        : <div className="tp-list ph-list">{fields.map(field => <FieldRow key={`${type}.${field.key}`} field={field} value={values[`${type}.${field.key}`] || ""} onChange={value => setValues(v => ({ ...v, [`${type}.${field.key}`]: value }))} />)}</div>}
      {jellyfinQuick && <p className="ph-foot">Next, approve TesPlay from a Jellyfin app where you're signed in. No password needed.</p>}
      {type === "silo" && <p className="ph-foot">Use the address of Silo's Jellyfin port (8096 unless you changed it), not its web page. With more than one profile, sign in as username#Profile.</p>}
      {error && <p className="ph-error" role="alert">{error}</p>}
    </form>
  </Page>;
}
