import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
function moduleUrl(path,replacements={}){
  let code=ts.transpileModule(readFileSync(new URL(path,import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
  for(const [name,url] of Object.entries(replacements))code=code.replaceAll(`'${name}'`,`'${url}'`).replaceAll(`"${name}"`,`"${url}"`);
  return 'data:text/javascript;base64,'+Buffer.from(code).toString('base64');
}
const apiUrl=moduleUrl('../src/api.ts');
const preferencesUrl=moduleUrl('../src/player-preferences.ts');
const {defaultPlaybackSettings,preferredSubtitleTrack}=await import(preferencesUrl);
const screenUrl=moduleUrl('../src/screen-capabilities.ts',{'./api':apiUrl,'@canvas-stream-player/player':import.meta.resolve('@canvas-stream-player/player')});
const screen=await import(screenUrl);
const mediaServersUrl=moduleUrl('../src/media-servers.ts');
const selectionUrl=moduleUrl('../src/playback-selection.ts',{'./api':apiUrl,'./media-servers':mediaServersUrl,'./player-preferences':preferencesUrl,'./screen-capabilities':screenUrl,mediabunny:import.meta.resolve('mediabunny')});
const {playbackPath,resolvePlayback,serverVod,titleSnapshot,serverSeek}=await import(selectionUrl);
const adapterUrl=moduleUrl('../src/tesplayer-adapter.ts',{'./api':apiUrl,'./media-servers':mediaServersUrl,'./player-preferences':preferencesUrl,'./playback-selection':selectionUrl,'@canvas-stream-player/contracts':import.meta.resolve('@canvas-stream-player/contracts'),'@canvas-stream-player/player':import.meta.resolve('@canvas-stream-player/player')});
const {createTesPlayAdapter,pictureSizes}=await import(adapterUrl);
const typesUrl=moduleUrl('../src/types.ts');
const {mergePlexContinuity}=await import(moduleUrl('../src/plex-continuity.ts',{'./types':typesUrl}));

test('temporary phone media resolves its authenticated descriptor instead of treating JSON as video', async t => {
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const requests=[];
  globalThis.fetch=async input=>{requests.push(String(input));return Response.json({url:'/api/media/temporary-source',type:'hls'});};
  const item={id:'remote-12345678-abcd-1234-1234-123456789abc',source:'Video link',type:'video',playbackUrl:'/api/remote/media/remote-12345678-abcd-1234-1234-123456789abc/playback'};
  const playback=await resolvePlayback(item,{},new AbortController().signal,{audioLanguage:null,subtitleLanguage:null,subtitlesEnabled:false,qualityId:'auto'});
  assert.deepEqual(requests,[item.playbackUrl]);
  assert.equal(playback.url,'/api/media/temporary-source');assert.equal(playback.type,'hls');
});

test('playback settings are encoded independently and direct playback starts with automatic defaults',()=>{
  const item={id:'movie 1',type:'movie',connectionId:'server&1'};
  const selected=new URL(playbackPath(item,{audioTrackId:'plex-audio-62',qualityId:'720p',compatibility:true,subtitleTrackId:'off'}),'https://tesplay.test');
  assert.equal(selected.searchParams.get('connectionId'),'server&1');assert.equal(selected.searchParams.get('audioTrackId'),'plex-audio-62');assert.equal(selected.searchParams.get('qualityId'),'720p');assert.equal(selected.searchParams.get('transcode'),'1');
  assert.equal(new URL(playbackPath(item),'https://tesplay.test').searchParams.has('audioTrackId'),false);
  assert.equal(new URL(playbackPath(item,{audioTrackId:'default'}),'https://tesplay.test').searchParams.has('audioTrackId'),false);
});

test('saved defaults match language aliases and available quality while absent tracks stay automatic or off',()=>{
  const preferences={audioLanguage:'nl-NL',subtitleLanguage:'en',subtitlesEnabled:true,qualityId:'720p'};
  const options={audio:[{id:'en',language:'eng'},{id:'nl',language:'nld'}],subtitles:[{id:'caption',language:'eng'}],qualities:[{id:'auto',label:'Auto'},{id:'high',label:'1080p'},{id:'medium',label:'720p'},{id:'low',label:'480p'}]};
  assert.deepEqual(defaultPlaybackSettings(options,preferences),{audioTrackId:'nl',subtitleTrackId:'caption',qualityId:'medium'});
  assert.equal(defaultPlaybackSettings({...options,qualities:options.qualities.filter(q=>q.id!=='medium')},preferences).qualityId,'low');
  assert.deepEqual(defaultPlaybackSettings({audio:[],subtitles:[],qualities:[]},preferences),{audioTrackId:'default',subtitleTrackId:'off',qualityId:'auto'});
  assert.equal(preferredSubtitleTrack(options.subtitles,{...preferences,subtitleLanguage:null}).id,'caption');
  assert.equal(preferredSubtitleTrack(options.subtitles,{...preferences,subtitlesEnabled:false}),undefined);
});

test('direct Plex playback reads saved defaults and explicit title choices take priority',async t=>{
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const requests=[],preferences={audioLanguage:'nl',subtitleLanguage:'en',subtitlesEnabled:true,qualityId:'720p'};
  globalThis.fetch=async input=>{
    const url=new URL(String(input),'https://tesplay.test');requests.push(url);
    if(url.pathname==='/api/player/preferences')return Response.json(preferences);
    if(url.pathname==='/api/playback/options')return Response.json({audio:[{id:'plex-audio-61',language:'eng'},{id:'plex-audio-62',language:'nld'}],subtitles:[],qualities:[]});
    return Response.json({provider:'plex',type:'hls',url:'/api/media/stream'});
  };
  const item={id:'movie',connectionId:'server',type:'movie',source:'Plex',providerType:'plex'};
  const playback=await resolvePlayback(item,{},new AbortController().signal);
  assert.equal(requests.at(-1).searchParams.get('audioTrackId'),'plex-audio-62');assert.equal(requests.at(-1).searchParams.get('qualityId'),'720p');assert.deepEqual(playback.defaults,preferences);
  await resolvePlayback(item,{audioTrackId:'default',qualityId:'auto',subtitleTrackId:'off'},new AbortController().signal);
  assert.equal(requests.at(-1).searchParams.has('audioTrackId'),false);assert.equal(requests.at(-1).searchParams.get('qualityId'),'auto');
});

test('server VOD: title time, seeks inside the produced part and new jobs outside it',()=>{
  const vod=serverVod({url:'/api/media/m_s',type:'hls',isLive:false,route:'server',processing:{mode:'copy',startSeconds:600,durationSeconds:3600}});
  assert.deepEqual(vod,{start:600,duration:3600});
  assert.equal(serverVod({url:'/api/media/m_l',type:'hls',isLive:true,route:'server',processing:{mode:'copy',startSeconds:0,durationSeconds:null}}),null,'live stays live');
  assert.equal(serverVod({url:'/api/media/m_b',type:'hls',route:'browser'}),null);
  const engine={isLive:true,positionSeconds:30,durationSeconds:null,seekableStartSeconds:0,seekableEndSeconds:40};
  assert.deepEqual(titleSnapshot(engine,vod),{...engine,isLive:false,positionSeconds:630,durationSeconds:3600,seekableStartSeconds:0,seekableEndSeconds:3600});
  assert.equal(titleSnapshot(engine,null),engine);
  assert.deepEqual(serverSeek(engine,vod,620),{engine:20});
  assert.deepEqual(serverSeek(engine,vod,700),{restart:700},'past what the job produced');
  assert.deepEqual(serverSeek(engine,vod,100),{restart:100},'before the job start');
  assert.deepEqual(serverSeek(engine,vod,9999),{restart:3599},'clamped to the title');
  assert.deepEqual(serverSeek({...engine,seekableStartSeconds:8},vod,620),{restart:620},'the playlist no longer starts at the job start');
  assert.deepEqual(serverSeek({...engine,seekableEndSeconds:70},vod,620),{restart:620},'FFmpeg may already have dropped the first segment');
  const held={...engine,positionSeconds:200,seekableStartSeconds:90,seekableEndSeconds:250,diagnostics:{bufferedAheadSeconds:40,bufferedBehindSeconds:25}};
  assert.deepEqual(serverSeek(held,vod,810),{engine:210},'the player already holds ten seconds ahead');
  assert.deepEqual(serverSeek(held,vod,790),{engine:190},'and ten seconds behind');
  assert.deepEqual(serverSeek(held,vod,840),{restart:840},'past what the player holds');
  assert.deepEqual(serverSeek(held,vod,770),{restart:770},'before what the player holds');
  assert.deepEqual(serverSeek({...held,seekableStartSeconds:195},vod,790),{restart:790},'the engine cannot seek before its playlist');
});

test('a refused codec is reported false so the real route picker converts it instead of copying it again',async t=>{
  const {pickRoute,validateCapabilities}=await import('../server/processing-policy.js');
  assert.deepEqual(['ac-3','ec-3','dtsc','hvc1.2.4.L120.B0','avc1.64001f','mp4a.40.2','vp09.00.10.08','mpeg'].map(screen.codecKey),['ac3','eac3','dts','hevc','h264','aac','vp9',null]);
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;screen.reportScreen(null);});
  const probe={codecs:{h264:true,hevc:true,aac:true,ac3:true},webglRenderer:'AMD Radeon'};
  const store=new Map([['tesplay-screen-probe-v1',JSON.stringify(probe)]]);
  const oldStorage=globalThis.sessionStorage;globalThis.sessionStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
  t.after(()=>{if(oldStorage===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=oldStorage;});
  let stored=null;const patches=[];
  globalThis.fetch=async(input,init={})=>{if(init.method==='PATCH'){stored=JSON.parse(init.body).capabilities;patches.push(stored);}return Response.json({capabilities:stored,effectiveProfile:'newer'});};
  screen.reportScreen(null);
  await screen.reportScreen('user-2');
  const ac3={container:'mpegts',video:{codec:'h264',bitDepth:8,height:720,fps:'25'},audio:[{codec:'ac3'}],live:false,duration:3600};
  const before=pickRoute({probe:ac3,provider:'xtream',screen:{route:'server',profile:'newer',capabilities:validateCapabilities(stored)}});
  assert.equal(before.ffmpegPlan.audio,'copy','the browser claimed AC-3, so route=server alone copies it');
  await screen.markUndecodable(['ac3']);
  const after=pickRoute({probe:ac3,provider:'xtream',screen:{route:'server',profile:'newer',capabilities:validateCapabilities(stored)}});
  assert.equal(after.route,'server');assert.equal(after.ffmpegPlan.audio,'aac');
  await screen.markUndecodable(['ac3']);
  assert.equal(patches.length,2,'an already reported codec is not sent again');
});

test('route=server and start= reach the route picker only',async t=>{
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const requests=[];
  globalThis.fetch=async input=>{requests.push(new URL(String(input),'https://tesplay.test'));return Response.json({url:'/api/media/m_x',type:'hls',route:'server'});};
  const defaults={audioLanguage:null,subtitleLanguage:null,subtitlesEnabled:false,qualityId:'auto'};
  await resolvePlayback({id:'1',connectionId:'iptv',type:'movie',source:'IPTV',providerType:'xtream'},{},new AbortController().signal,defaults,{start:754.6});
  await resolvePlayback({id:'remote-12345678-abcd-1234-1234-123456789abc',type:'video',source:'Link',playbackUrl:'/api/remote/media/remote-12345678-abcd-1234-1234-123456789abc/playback'},{},new AbortController().signal,defaults,{start:0});
  await resolvePlayback({id:'2',connectionId:'iptv',type:'movie',source:'IPTV',providerType:'xtream'},{},new AbortController().signal,defaults);
  assert.deepEqual(requests.map(u=>[u.pathname,u.searchParams.get('route'),u.searchParams.get('start')]),[
    ['/api/playback','server','754'],['/api/remote/media/remote-12345678-abcd-1234-1234-123456789abc/playback','server',null],['/api/playback',null,null]]);
});

test('device report: probed once per browser session, sent only when the server session has none, valid for the server',async t=>{
  const {validateCapabilities}=await import('../server/processing-policy.js');
  const {youtubeOptions}=await import('../server/youtube.js');
  const saved={fetch:globalThis.fetch,location:globalThis.location,document:globalThis.document,VideoDecoder:globalThis.VideoDecoder,AudioDecoder:globalThis.AudioDecoder};
  t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete globalThis[k];else globalThis[k]=v;});
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  const supported=new Set(['avc1.42E01E','vp09.00.10.08','mp4a.40.2','opus','flac','mp3']);
  let probes=0;
  globalThis.VideoDecoder={async isConfigSupported(c){probes++;return {supported:supported.has(c.codec)};}};
  globalThis.AudioDecoder={async isConfigSupported(c){probes++;if(c.codec==='dtsc')throw new TypeError('unknown codec');return {supported:supported.has(c.codec)};}};
  const gl={RENDERER:1,UNMASKED:2,getExtension:name=>name==='WEBGL_debug_renderer_info'?{UNMASKED_RENDERER_WEBGL:2}:null,getParameter:p=>p===2?'Mesa Intel(R) HD Graphics 505 (APL 3)\n':'WebKit WebGL'};
  globalThis.document={createElement:()=>({getContext:type=>type==='webgl'?gl:null})};
  const store=new Map(),storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
  const first=await screen.probeScreen(storage);
  assert.equal(first.webglRenderer,'Mesa Intel(R) HD Graphics 505 (APL 3)');
  assert.deepEqual(Object.keys(first.codecs).sort(),['aac','ac3','av1','dts','eac3','flac','h264','hevc','mp2','mp3','opus','vp9']);
  assert.equal(first.codecs.vp9,true);assert.equal(first.codecs.av1,false);assert.equal(first.codecs.dts,false);assert.equal(first.codecs.ac3,false);
  assert.deepEqual(validateCapabilities(first),first,'the server accepts the report as sent');
  const count=probes;
  assert.deepEqual(await screen.probeScreen(storage),first);assert.equal(probes,count,'cached for the session');

  const requests=[];let stored=null;
  globalThis.fetch=async(input,init={})=>{
    const url=new URL(String(input),'https://tesplay.test');requests.push([init.method||'GET',url.pathname,url.search]);
    if(url.pathname==='/api/processing/screen'){if(init.method==='PATCH')stored=JSON.parse(init.body).capabilities;return Response.json({route:'auto',capabilities:stored,effectiveProfile:stored?'older':'newer'});}
    if(url.pathname==='/api/player/preferences')return Response.json({audioLanguage:'nl',subtitleLanguage:null,subtitlesEnabled:false,qualityId:'auto'});
    return Response.json({url:'/api/media/m_yt',type:'video',provider:'youtube'});
  };
  const info=await screen.reportScreen('user-1');
  assert.equal(info.effectiveProfile,'older');assert.ok(stored?.codecs);
  await screen.reportScreen('user-1');
  assert.deepEqual(requests.map(r=>r[0]),['GET','PATCH'],'once per signed-in session');
  screen.reportScreen(null);
  await screen.reportScreen('user-1');
  assert.deepEqual(requests.slice(2).map(r=>r[0]),['GET'],'the server already has this report');

  requests.length=0;
  await resolvePlayback({id:'dQw4w9WgXcQ',type:'video',source:'YouTube',playbackUrl:'https://youtu.be/dQw4w9WgXcQ'},{},new AbortController().signal);
  await resolvePlayback({id:'dQw4w9WgXcQ',connectionId:'yt',type:'video',source:'YouTube',providerType:'youtube'},{},new AbortController().signal);
  const youtube=requests.filter(r=>r[1]!=='/api/player/preferences').map(r=>[r[1],Object.fromEntries(new URLSearchParams(r[2]))]);
  assert.deepEqual(youtube[0],['/api/youtube/resolve/dQw4w9WgXcQ',{audioLanguage:'nl',screenProfile:'older',codecs:'vp9'}]);
  assert.deepEqual(youtube[1][1],{connectionId:'yt',itemId:'dQw4w9WgXcQ',kind:'video',audioLanguage:'nl',screenProfile:'older',codecs:'vp9'});
  for(const [,query] of youtube)assert.doesNotThrow(()=>youtubeOptions(query),'valid per the server');
  screen.reportScreen(null);
});

test('Jellyfin quality is a server-side cap: sent to /playback and not read as an HLS rendition',async t=>{
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const requests=[];
  globalThis.fetch=async input=>{
    const url=new URL(String(input),'https://tesplay.test');requests.push(url);
    if(url.pathname==='/api/playback/options')return Response.json({audio:[{id:'jellyfin-audio-1',language:'eng',selected:true},{id:'jellyfin-audio-2',language:'nld'}]});
    if(url.pathname==='/api/playback')return Response.json({provider:'jellyfin',type:'hls',url:'/api/media/m_jf'});
    if(url.pathname==='/api/media/m_jf')return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720\n/api/media/m_jf_child\n');
    return new Response('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n/api/media/m_seg\n#EXT-X-ENDLIST\n');
  };
  const item={id:'a'.repeat(32),connectionId:'den',type:'movie',source:'Den',providerType:'jellyfin'};
  const playback=await resolvePlayback(item,{},new AbortController().signal,{audioLanguage:'nl',subtitleLanguage:null,subtitlesEnabled:false,qualityId:'720p'});
  assert.deepEqual(requests.map(u=>u.pathname),['/api/playback/options','/api/playback']);
  assert.deepEqual([requests[1].searchParams.get('qualityId'),requests[1].searchParams.get('audioTrackId')],['720p','jellyfin-audio-2']);
  const adapter=await createTesPlayAdapter(playback,item,new AbortController().signal);
  assert.equal(adapter.session.selectedQualityId,'auto');
});

test('HLS audio and quality selections preserve each other, subtitles are discovered, and stale requests cannot replace a session',async t=>{
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const root='#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="/api/media/audioEN"\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",NAME="Dutch",LANGUAGE="nl",URI="/api/media/audioNL"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="captions",NAME="English",LANGUAGE="en",URI="/api/media/captions"\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,AUDIO="sound"\n/api/media/q1080\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,AUDIO="sound"\n/api/media/q720\n';
  globalThis.fetch=async(input,init)=>init?.method==='DELETE'?Response.json({ok:true}):new Response(new URL(String(input)).pathname==='/api/media/root'?root:'#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n/api/media/segment\n#EXT-X-ENDLIST\n');
  const lifetime=new AbortController();t.after(()=>lifetime.abort());
  const adapter=await createTesPlayAdapter({type:'hls',url:'/api/media/root',settings:{audioTrackId:'hls-audio-nl-Dutch',qualityId:'quality-1'}},{id:'film',type:'movie',source:'fixture'},lifetime.signal);
  assert.equal(adapter.session.selectedQualityId,'quality-1');assert.equal(adapter.session.selectedAudioTrackId,'hls-audio-nl-Dutch');assert.match(adapter.session.endpoints[0].accessUrl,/q720$/);assert.match(adapter.session.endpoints[1].accessUrl,/audioNL$/);assert.equal(adapter.session.subtitles[0].deliveryFormat,'hls-webvtt');assert.equal(adapter.session.subtitles[0].url,'/api/v1/media/captions');
  const defaults={audioLanguage:'nl',subtitleLanguage:'en',subtitlesEnabled:true,qualityId:'720p'};
  const fromDefaults=await createTesPlayAdapter({type:'hls',url:'/api/media/root',defaults},{id:'film',type:'movie',source:'fixture'},lifetime.signal);
  assert.equal(fromDefaults.session.selectedQualityId,'quality-1');assert.equal(fromDefaults.session.selectedAudioTrackId,'hls-audio-nl-Dutch');assert.match(fromDefaults.session.endpoints[1].accessUrl,/audioNL$/);
  const explicit=await createTesPlayAdapter({type:'hls',url:'/api/media/root',defaults,settings:{audioTrackId:'hls-audio-en-English',qualityId:'auto'}},{id:'film',type:'movie',source:'fixture'},lifetime.signal);
  assert.equal(explicit.session.selectedQualityId,'auto');assert.equal(explicit.session.selectedAudioTrackId,'hls-audio-en-English');
  const switched=await adapter.services.requestSelection(adapter.session.id,{audioTrackId:'hls-audio-en-English',expectedGenerationId:adapter.session.generationId},lifetime.signal);
  assert.equal(switched.selectedQualityId,'quality-1');assert.match(switched.endpoints[1].accessUrl,/audioEN$/);
  const quality=await adapter.services.requestSelection(switched.id,{qualityId:'quality-0',expectedGenerationId:switched.generationId},lifetime.signal);
  assert.equal(quality.selectedAudioTrackId,'hls-audio-en-English');assert.match(quality.endpoints[0].accessUrl,/q1080$/);
  await assert.rejects(adapter.services.requestSelection(adapter.session.id,{audioTrackId:'hls-audio-nl-Dutch',expectedGenerationId:adapter.session.generationId},lifetime.signal),/out of date/);
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(adapter.services.requestSelection(quality.id,{audioTrackId:'hls-audio-nl-Dutch',expectedGenerationId:quality.generationId},cancelled.signal));
  const stillCurrent=await adapter.services.requestSelection(quality.id,{qualityId:'quality-1',expectedGenerationId:quality.generationId},lifetime.signal);assert.equal(stillCurrent.selectedAudioTrackId,'hls-audio-en-English');
});

test('Plex continuity merges newer server watch time, preserves unsynced local checkpoints and deduplicates watchlist',()=>{
  const item={id:'1',connectionId:'plex',source:'Plex',type:'movie',title:'Movie'},other={...item,id:'2'};
  const local={favorites:[],progress:[{item,seconds:60,duration:120,updatedAt:'2026-10-01T00:00:00Z'},{item:other,seconds:75,duration:120,updatedAt:'2026-10-09T00:00:00Z'}]};
  const server={progress:[{item,seconds:90,duration:120,updatedAt:'2026-10-08T00:00:00Z'},{item:other,seconds:20,duration:120,updatedAt:'2026-10-01T00:00:00Z'}],watchlist:[item,item]};
  server.progress[1].item={...other,backdrop:'/fresh-art'};
  const result=mergePlexContinuity(local,[server]);assert.equal(result.progress.find(p=>p.item.id==='1').seconds,90);assert.equal(result.progress.find(p=>p.item.id==='2').seconds,75);assert.equal(result.plexWatchlist.length,1);
  assert.equal(result.progress.find(p=>p.item.id==='2').item.backdrop,'/fresh-art');
});

test('direct files discover actual audio tracks with valid pinned selectors and can switch the second track',async t=>{
  const bytes=readFileSync(new URL('./fixtures/two-audio.m4a',import.meta.url)),oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const asked=[];
  globalThis.fetch=async(input,init)=>{
    asked.push(String(input?.url || input));
    if(init?.method==='DELETE')return Response.json({ok:true});
    init?.signal?.throwIfAborted();
    const range=/bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('range')||'');
    const start=range?Number(range[1]):0,end=range?.[2]?Math.min(bytes.length-1,Number(range[2])):bytes.length-1;
    return new Response(bytes.subarray(start,end+1),{status:range?206:200,headers:{'Content-Type':'audio/mp4','X-Csp-Representation-Id':'mr1_'+ 'a'.repeat(43),'Content-Length':String(end-start+1),...(range?{'Content-Range':`bytes ${start}-${end}/${bytes.length}`}:{})}});
  };
  const lifetime=new AbortController();t.after(()=>lifetime.abort());
  const adapter=await createTesPlayAdapter({type:'audio',url:'/api/media/file',defaults:{audioLanguage:'nl',subtitleLanguage:null,subtitlesEnabled:false,qualityId:'720p'}},{id:'file',type:'audio',source:'fixture'},lifetime.signal);
  assert.equal(adapter.session.tracks.length,2);assert.deepEqual(adapter.session.tracks.map(t=>t.language),['eng','nld']);
  assert.equal(adapter.session.selectedAudioTrackId,adapter.session.tracks[1].id);assert.equal(adapter.session.selectedQualityId,null);
  const endpoint=adapter.session.endpoints[0];assert.match(endpoint.representationId,/^mr1_[A-Za-z0-9_-]{43}$/);assert.equal(endpoint.representation,'mediabunny-track-number-per-type-v1');
  for(const track of adapter.session.tracks){assert.equal(track.selector.representationId,endpoint.representationId);assert.equal(track.selector.resourceId,endpoint.resourceId);assert.equal(track.selector.kind,'file-track');}
  const switched=await adapter.services.requestSelection(adapter.session.id,{audioTrackId:adapter.session.tracks[1].id,expectedGenerationId:adapter.session.generationId},lifetime.signal);
  assert.equal(switched.selectedAudioTrackId,adapter.session.tracks[1].id);assert.equal(switched.endpoints[0].representationId,endpoint.representationId);

  const audioTracks=[{id:'plex-audio-61',language:'eng',label:'English'},{id:'plex-audio-62',language:'nld',label:'Dutch'}];
  const plex=await createTesPlayAdapter({type:'audio',provider:'plex',directPlay:true,url:'/api/media/plexfile',audioTracks,selectedAudioTrackId:'plex-audio-61'},{id:'9',type:'movie',source:'Plex',connectionId:'server'},lifetime.signal);
  asked.length=0;
  const dutch=await plex.services.requestSelection(plex.session.id,{audioTrackId:'plex-audio-62',expectedGenerationId:plex.session.generationId},lifetime.signal);
  assert.equal(dutch.selectedAudioTrackId,'plex-audio-62');assert.equal(dutch.endpoints[0].accessUrl,plex.session.endpoints[0].accessUrl);
  assert.deepEqual(asked.filter(url=>url.includes('/playback')),[],'a Direct Play file keeps its address, because a new one cannot use the tracks already found');
});

test('picture sizes list each size once, from Auto\'s audio group, at its best bitrate', () => {
  const v=(id,height,bandwidth,audioGroup)=>({audioGroup,quality:{id,label:`${height}p`,height,bandwidth}});
  const list=[v('a',1080,8001098,'aud1'),v('b',1080,6312875,'aud1'),v('c',720,3216424,'aud1'),v('d',1080,8223601,'aud2'),v('e',540,2390686,'aud2')];
  assert.deepEqual(pictureSizes(list,list[0]).map(q=>q.id),['a','c']);
});

test('preferences and the playback answer are asked together only when the question does not depend on them',async t=>{
  const oldFetch=globalThis.fetch,oldLocation=globalThis.location;
  globalThis.location={origin:'https://tesplay.test',href:'https://tesplay.test/'};
  t.after(()=>{globalThis.fetch=oldFetch;if(oldLocation===undefined)delete globalThis.location;else globalThis.location=oldLocation;});
  const preferences={audioLanguage:'nl',subtitleLanguage:null,subtitlesEnabled:false,qualityId:'720p'};
  const ask=async(item,settings)=>{
    const paths=[];let answer;
    globalThis.fetch=async input=>{const url=new URL(String(input),'https://tesplay.test');paths.push(url.pathname+url.search);
      if(url.pathname==='/api/player/preferences')return new Promise(resolve=>{answer=()=>resolve(Response.json(preferences));});
      return Response.json(url.pathname.endsWith('/options')?{audio:[]}:{type:'video',url:'/api/media/stream'});};
    const done=resolvePlayback(item,settings,new AbortController().signal);
    await new Promise(resolve=>setTimeout(resolve,5));
    const early=paths.filter(path=>path.startsWith('/api/playback?'));
    answer();assert.deepEqual((await done).defaults,preferences);
    return {early,final:paths.filter(path=>path.startsWith('/api/playback?'))};
  };
  const item=(providerType,id='1')=>({id,connectionId:'c',type:'movie',source:'S',providerType});
  const iptv=await ask(item('xtream'),{});
  assert.deepEqual(iptv.early,['/api/playback?connectionId=c&itemId=1&kind=movie']);assert.deepEqual(iptv.final,iptv.early);
  assert.equal((await ask(item('plex'),{audioTrackId:'default',qualityId:'auto'})).early.length,1);
  for(const [kind,settings] of [['plex',{}],['plex',{qualityId:'auto'}],['jellyfin',{}],['youtube',{}]]){
    const asked=await ask(item(kind),settings);assert.equal(asked.early.length,0,kind);assert.equal(asked.final.length,1,kind);
  }
});
