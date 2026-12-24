import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync,readFileSync,utimesSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import express from 'express';
import {request} from 'node:http';
import {brotliCompressSync,brotliDecompressSync,gunzipSync,gzipSync} from 'node:zlib';
import {compressJson,retainUiAssets,serveUiAssets} from '../server/ui-assets.js';
test('deployment retains old public chunks for open tabs, without copying private data',t=>{
 const root=mkdtempSync(join(tmpdir(),'tesplay-ui-assets-')),source=join(root,'build'),data=join(root,'data'),cache=join(data,'ui-assets');t.after(()=>rmSync(root,{recursive:true,force:true}));mkdirSync(source);mkdirSync(data);writeFileSync(join(data,'private.key'),'private');
 writeFileSync(join(source,'page-old.js'),'old chunk');retainUiAssets(source,cache);
 rmSync(join(source,'page-old.js'));writeFileSync(join(source,'page-new.js'),'new chunk');retainUiAssets(source,cache);
 assert.equal(readFileSync(join(cache,'page-old.js'),'utf8'),'old chunk');assert.equal(readFileSync(join(cache,'page-new.js'),'utf8'),'new chunk');assert.equal(existsSync(join(cache,'private.key')),false);
 const old=(Date.now()-15*86400000)/1000;utimesSync(join(cache,'page-old.js'),old,old);retainUiAssets(source,cache);assert.equal(existsSync(join(cache,'page-old.js')),false);assert.equal(existsSync(join(cache,'page-new.js')),true);
});

test('assets and large JSON are compressed only for browsers that accept it',async t=>{
 const root=mkdtempSync(join(tmpdir(),'tesplay-ui-encoding-')),code='const page="ready";'.repeat(50);
 writeFileSync(join(root,'page.js'),code);writeFileSync(join(root,'page.js.br'),brotliCompressSync(code));writeFileSync(join(root,'page.js.gz'),gzipSync(code));writeFileSync(join(root,'font.woff2'),'font');
 const app=express();app.use('/assets',serveUiAssets(root));app.use('/assets',(_req,res)=>res.sendStatus(404));
 app.get('/large',compressJson,(_req,res)=>res.status(201).json({text:'long '.repeat(1000)}));app.get('/small',compressJson,(_req,res)=>res.json({ok:true}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});});
 const get=(path,encoding)=>new Promise((resolve,reject)=>request({port:server.address().port,path,headers:encoding?{'accept-encoding':encoding}:{}},res=>{const parts=[];res.on('data',d=>parts.push(d));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}));}).on('error',reject).end());
 for(const [encoding,name,unpack] of [['gzip, deflate, br','br',brotliDecompressSync],['gzip','gzip',gunzipSync],['',undefined,value=>value],['br;q=0, identity',undefined,value=>value]]) {
  const asset=await get('/assets/page.js',encoding);assert.equal(asset.headers['content-encoding'],name);assert.equal(unpack(asset.body).toString(),code);
  assert.match(asset.headers['content-type'],/^text\/javascript/);assert.match(asset.headers['cache-control'],/max-age=31536000, immutable/);assert.equal(asset.headers.vary,'Accept-Encoding');
  const json=await get('/large',encoding);assert.equal(json.status,201);assert.equal(json.headers['content-encoding'],name);assert.equal(JSON.parse(unpack(json.body)).text.length,5000);
 }
 assert.equal((await get('/small','br')).headers['content-encoding'],undefined);
 const font=await get('/assets/font.woff2','br');assert.equal(font.headers['content-encoding'],undefined);assert.equal(font.body.toString(),'font');
 const missing=await get('/assets/gone.js','br');assert.equal(missing.status,404);assert.equal(missing.headers['cache-control'],undefined);
});
