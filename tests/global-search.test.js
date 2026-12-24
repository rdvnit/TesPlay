import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const source=ts.transpileModule(fs.readFileSync(new URL('../src/global-search.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {searchConnection}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
test('global Plex search requests every visible library and keeps results when another fails',async()=>{
 const paths=[];const signal=new AbortController().signal;
 const rows=await searchConnection({id:'plex',name:'Plex',type:'plex'},"You're",async path=>{
   paths.push(path);if(path.includes('/sections'))return {sections:[{id:'1',title:'Movies',folderId:'movies'},{id:'2',title:'TV shows',folderId:'shows'}]};
   const params=new URL(path,'https://test.local').searchParams;assert.equal(params.get('q'),"You're");assert.equal(params.get('kind'),'all');
   if(params.get('parentId')==='shows')throw Error('Show library unavailable');return {items:[{id:'match',title:"You're",type:'movie'}],hasMore:true};
 },signal);
 assert.equal(paths.length,3);assert.equal(rows[0].items.length,1);assert.equal(rows[0].hasMore,true);assert.match(rows[1].error,/unavailable/);
});
test('global YouTube search includes channels and videos and preserves its next page',async()=>{
 const rows=await searchConnection({id:'yt',name:'API',type:'youtube'},'A & B',async path=>{assert.equal(path,'/youtube/yt/search?q=A%20%26%20B');return {items:[{id:'abcdefghijk',type:'video'}],channels:[{id:'UCmatch',title:'A & B'}],nextPageToken:'page two'};},new AbortController().signal);
 assert.equal(rows[0].title,'YouTube');assert.equal(rows[0].channels[0].title,'A & B');assert.equal(rows[0].nextPageToken,'page two');
});
const {answersAtOnce,likelyGroup,settledGroup}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const {paginate}=await import('../server/providers.js');
const iptv={id:'tv',name:'IPTV',type:'xtream'};
const words=['Paper','Glass','Café','North','TV','the'];
const titles=Array.from({length:600},(_,i)=>({id:String(i),type:'movie',title:`${words[i%6]} ${words[(i>>2)%6]} ${i}`}));
const answer=(query,connection=iptv,extra={})=>({query,group:{id:'tv',title:'IPTV',connection,path:'',page:1,...paginate(titles,{q:query,limit:'60'}),...extra}});
test('a narrower search answered from memory has exactly the rows the server would return',()=>{
 let reused=0;
 for(const wide of ['paper g','GLASS','café n','north 1','tv','1','e'])for(const query of [wide+'l',wide+'5',wide+' ',wide.toUpperCase()+'1','x'+wide]) {
   const known=settledGroup([answer(wide)],iptv,query.trim());
   if(!known||query.trim()===wide)continue;
   const server=paginate(titles,{q:query,limit:'60'});
   assert.deepEqual(known.items,server.items,`${wide} -> ${query}`);assert.equal(!!known.hasMore,server.hasMore);reused++;
 }
 assert.ok(reused>5);
});
test('a cut-off, failed or outdated answer is never taken as the final one',()=>{
 assert.equal(answer('e').group.hasMore,true);
 assert.equal(settledGroup([answer('e')],iptv,'pape'),undefined);
 assert.equal(settledGroup([answer('paper g',iptv,{error:'Offline'})],iptv,'paper gl'),undefined);
 assert.equal(settledGroup([answer('paper g')],iptv,'paper'),undefined);
 assert.equal(settledGroup([answer('paper g')],{...iptv,access:{kinds:['live']}},'paper gl'),undefined);
 assert.equal(likelyGroup([answer('paper g')],{...iptv},'paper gl'),undefined);
});
test('rows shown while the server answers all match the typed text and offer no next page',()=>{
 const group=likelyGroup([answer('e'),answer('pa')],iptv,'pape');
 assert.ok(group.items.length>0&&group.items.length<=60);
 assert.ok(group.items.every(item=>item.title.toLowerCase().includes('pape')));
 assert.equal(new Set(group.items.map(item=>item.id)).size,group.items.length);
 assert.equal(group.hasMore,undefined);
 assert.equal(likelyGroup([answer('pa')],iptv,'zzz'),undefined);
});
test('only sources that TesPlay searches in its own memory are asked at every key',()=>{
 const types=['xtream','m3u','freetv','youtube','plex','jellyfin','emby','stremio','channels','drive','local'];
 assert.deepEqual(types.filter(type=>answersAtOnce({id:type,name:type,type})),['xtream','m3u','freetv']);
});
