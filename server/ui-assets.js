import {mkdirSync,readdirSync,copyFileSync,statSync,unlinkSync,utimesSync} from 'node:fs';
import {extname,join} from 'node:path';
import {brotliCompressSync,constants,gzipSync} from 'node:zlib';
import express from 'express';

export function retainUiAssets(source,destination,now=Date.now()) {
  mkdirSync(destination,{recursive:true,mode:0o700});
  const current=new Set();
  for(const entry of readdirSync(source,{withFileTypes:true})) {
    if(!entry.isFile())continue;
    current.add(entry.name);const target=join(destination,entry.name);
    copyFileSync(join(source,entry.name),target);utimesSync(target,now/1000,now/1000);
  }
  const cached=readdirSync(destination,{withFileTypes:true}).filter(entry=>entry.isFile()).map(entry=>({name:entry.name,...statSync(join(destination,entry.name))})).sort((a,b)=>a.mtimeMs-b.mtimeMs);
  let size=cached.reduce((sum,file)=>sum+file.size,0);
  for(const file of cached) {
    if(current.has(file.name))continue;
    if(file.mtimeMs<now-14*86400000 || size>64*1024*1024) {unlinkSync(join(destination,file.name));size-=file.size;}
  }
}

const encodingFor=req=>req.acceptsEncodings('br')?'br':req.acceptsEncodings('gzip')?'gzip':null;
const types={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};

export function serveUiAssets(directory) {
  const names=new Set(readdirSync(directory));
  const files=express.static(directory,{index:false,maxAge:'1y',immutable:true});
  return (req,res,next)=>{
    const name=req.path.slice(1),type=types[extname(name)],encoding=encodingFor(req),packed=`${name}.${encoding==='br'?'br':'gz'}`;
    if(type&&names.has(packed)) {
      res.vary('Accept-Encoding');
      if(encoding) {res.set({'Content-Type':type,'Content-Encoding':encoding});req.url=`/${packed}`;}
    }
    files(req,res,next);
  };
}

export function compressJson(req,res,next) {
  const json=res.json;
  res.json=value=>{
    const body=JSON.stringify(value),encoding=encodingFor(req);
    if(!body||body.length<1400||!encoding)return json.call(res,value);
    res.vary('Accept-Encoding');
    res.set({'Content-Type':'application/json; charset=utf-8','Content-Encoding':encoding});
    return res.send(encoding==='br'?brotliCompressSync(body,{params:{[constants.BROTLI_PARAM_QUALITY]:4}}):gzipSync(body));
  };
  next();
}
