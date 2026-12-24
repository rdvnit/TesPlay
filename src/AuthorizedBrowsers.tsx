import {useCallback,useEffect,useState} from 'react';
import {Monitor,Smartphone,Globe,RefreshCw} from 'lucide-react';
import {api,errorMessage} from './api';
import {Busy,Modal} from './components';
import {Group,MiniButton} from './settings/rows';
type BrowserAuthorization={id:string;name:string;role:'screen'|'remote'|'browser';current:boolean;scope:'full'|'remote';lastSeen:string|null;authorizedAt:string|null;screen:string|null};
function lastSeen(value:string|null) {
  if(!value)return 'Not recorded';
  const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60000));
  if(minutes<1)return 'Just now';
  if(minutes<60)return `${minutes} minute${minutes===1?'':'s'} ago`;
  if(minutes<1440){const hours=Math.floor(minutes/60);return `${hours} hour${hours===1?'':'s'} ago`;}
  return new Date(value).toLocaleDateString();
}
export default function AuthorizedBrowsers({onRemovedCurrent,onCount}:{onRemovedCurrent:()=>Promise<void>;onCount?:(count:number)=>void}) {
  const [browsers,setBrowsers]=useState<BrowserAuthorization[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('');
  const [selected,setSelected]=useState<BrowserAuthorization|null>(null),[removing,setRemoving]=useState(false);
  const load=useCallback(async(signal?:AbortSignal)=>{
    setLoading(true);
    try{const result=await api<{browsers:BrowserAuthorization[]}>('/browsers',undefined,undefined,signal);if(!signal?.aborted){setBrowsers(result.browsers);onCount?.(result.browsers.length);setError('');}}
    catch(e){if(!signal?.aborted)setError(errorMessage(e));}
    finally{if(!signal?.aborted)setLoading(false);}
  },[onCount]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
  return <>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {loading&&!browsers.length?<Busy label="Loading signed-in screens…"/>:<Group title="Signed-in screens" foot="Signing out a screen also disconnects the phone remotes it paired by QR code.">
      {browsers.map(browser=>{
        const Icon=browser.role==='screen'?Monitor:browser.role==='remote'?Smartphone:Globe;
        const detail=[browser.current?'This screen':browser.role==='screen'?'Screen':browser.role==='remote'?'Phone remote':'Browser',browser.screen?`controls ${browser.screen}`:'',browser.scope==='remote'?'remote only':'',lastSeen(browser.lastSeen)].filter(Boolean).join(' · ');
        return <div className="tp-li" key={browser.id}><span className="st-dev" aria-hidden="true"><Icon/></span>
          <span className="grow"><b>{browser.name}</b><span><time dateTime={browser.lastSeen||undefined} title={browser.lastSeen?new Date(browser.lastSeen).toLocaleString():undefined}>{detail}</time></span></span>
          <MiniButton aria-label={`Sign out ${browser.name}${browser.current?' (this screen)':''}`} onClick={()=>setSelected(browser)}>Sign out</MiniButton></div>;
      })}
      <button type="button" className="tp-li st-quiet-row" disabled={loading} onClick={()=>void load()}><RefreshCw className="tp-chev" aria-hidden="true"/><span className="grow"><span>Refresh the list</span></span></button>
    </Group>}
    {selected&&<Modal title={selected.current?'Sign out this screen?':`Sign out ${selected.name}?`} onClose={()=>{if(!removing)setSelected(null);}}><p>{selected.current?'You will be signed out of this browser.':`${selected.name} will lose its authorization.`}{selected.role==='screen'?' Its QR-authorized remotes will also be disconnected.':''}</p><div className="form-actions"><button className="button danger" disabled={removing} onClick={async()=>{
      setRemoving(true);setError('');
      try{await api(`/browsers/${encodeURIComponent(selected.id)}`,{},'DELETE');const current=selected.current;setSelected(null);if(current)await onRemovedCurrent();else await load();}
      catch(e){setError(errorMessage(e));}finally{setRemoving(false);}
    }}>{removing?'Signing out…':selected.current?'Sign out here':'Sign out'}</button><button className="button ghost" disabled={removing} onClick={()=>setSelected(null)}>Cancel</button></div></Modal>}
  </>;
}
