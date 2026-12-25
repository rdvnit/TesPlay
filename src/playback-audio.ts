import { artTitle, mediaLine } from './home-rows';
import { mediaInfo, mediaSource } from './media-source';
import { readScreenPreferences } from './screen-preferences';
import type { MediaItem } from './types';

let context: AudioContext | undefined;
export function getPlaybackAudio() {
  if(!context || context.state==='closed') {
    if(typeof AudioContext==='undefined')return undefined;
    context=new AudioContext({latencyHint:'playback'});
  }
  return context;
}
export function beginPlaybackGesture(item?: MediaItem) {
  try { const audio=getPlaybackAudio(); if(audio && audio.state!=='running')void audio.resume().catch(()=>{}); } catch { void 0; }
  if(!readScreenPreferences().carAudioControls)return;
  if(item)mediaSource.open(mediaInfo(artTitle(item),mediaLine(item),[item.poster,item.backdrop],location.href),item.type==='live');
  mediaSource.prime();
}
export function closePlaybackAudio() {const previous=context;context=undefined;void previous?.close().catch(()=>{});}
