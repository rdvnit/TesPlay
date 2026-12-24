import {useEffect,useRef,useState} from 'react';
import {Monitor} from 'lucide-react';
import {api,errorMessage} from './api';
import type {Auth} from './types';
type Screen={id:string;name:string;online:boolean};
export type WithCode=(send:(householdCode?:string)=>Promise<void>)=>Promise<void>;
export default function RemoteConnect({onConnected,withCode}:{onConnected:(auth:Auth,roomId:string)=>void;withCode:WithCode}) {
  const [screens,setScreens]=useState<Screen[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const tried=useRef('');
  useEffect(()=>{
    const controller=new AbortController();let pending=false;
    const discover=async()=>{
      if(pending)return;pending=true;
      try{
        const result=await api<{screens:Screen[]}>('/remote/screens',undefined,undefined,controller.signal);
        if(controller.signal.aborted)return;
        setScreens(result.screens);
        const online=result.screens.filter(s=>s.online);
        if(online.length===1&&tried.current!==online[0].id){setBusy(true);await withCode(async householdCode=>{tried.current=online[0].id;const auth=await api<Auth&{roomId:string}>('/remote/connect',{screenId:online[0].id,householdCode},undefined,controller.signal);if(!controller.signal.aborted)onConnected(auth,auth.roomId);});}
      }catch(e){tried.current='';if(!controller.signal.aborted)setError(errorMessage(e));}
      finally{pending=false;if(!controller.signal.aborted)setBusy(false);}
    };
    void discover();const timer=window.setInterval(discover,5000);return()=>{controller.abort();window.clearInterval(timer);};
  },[onConnected,withCode]);
  return <>
    <p className="ph-lead">{busy?'Connecting to your screen…':screens.length?'Choose a screen signed in to your account. No QR needed.':'Open TesPlay on the car\'s screen. It shows up here on its own.'}</p>
    {!!screens.length&&<div className="tp-list ph-list ph-gap" role="group" aria-label="Your screens">{screens.map(screen=><button type="button" className="tp-li" key={screen.id} disabled={busy} onClick={async()=>{
      setBusy(true);setError('');try{await withCode(async householdCode=>{const auth=await api<Auth&{roomId:string}>('/remote/connect',{screenId:screen.id,householdCode});onConnected(auth,auth.roomId);});}catch(e){setError(errorMessage(e));}finally{setBusy(false);}
    }}><Monitor className="tp-chev" aria-hidden="true"/><span className="grow"><b>{screen.name}</b><span>{screen.online?'Online':'Offline'}</span></span></button>)}</div>}
    {error&&<p className="ph-error" role="alert">{error}</p>}
  </>;
}
