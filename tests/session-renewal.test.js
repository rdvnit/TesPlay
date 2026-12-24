import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../server/index.js';
import {SESSION_LIFETIME_MS,SESSION_RENEW_AFTER_MS} from '../server/security.js';
const password='renewal fixture password';
const DAY=24*60*60*1000;

async function fixture(t) {
  const dataDir=await mkdtemp(join(tmpdir(),'tesplay-renewal-'));
  const instance=await createApp({dataDir,setupToken:'renewal-test-setup',registerProviders:false,quiet:true});
  const server=instance.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const db=new DatabaseSync(join(dataDir,'aperture.sqlite'));
  t.after(async()=>{db.close();instance.close();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dataDir,{recursive:true,force:true});});
  const client=()=>{let cookie='';return async(path,body)=>{
    const response=await fetch(`http://127.0.0.1:${server.address().port}${path}`,{method:body===undefined?'GET':'POST',headers:{cookie,...(body!==undefined?{'Content-Type':'application/json'}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const setCookie=response.headers.get('set-cookie');
    if(setCookie)cookie=setCookie.split(';')[0];
    return{status:response.status,setCookie,cookies:response.headers.getSetCookie(),data:await response.json()};
  };};
  const request=client();
  await request('/api/auth/setup',{name:'Fixture owner',username:'fixture_owner',password,setupToken:'renewal-test-setup'});
  const expiry=()=>db.prepare('SELECT expires_at FROM sessions').get().expires_at;
  const setExpiry=at=>db.prepare('UPDATE sessions SET expires_at=?').run(at);
  return{request,client,expiry,setExpiry};
}

test('a session lasts 30 days and its cookie says so',async t=>{
  assert.equal(SESSION_LIFETIME_MS,30*DAY);
  const f=await fixture(t);
  const login=await f.request('/api/auth/login',{username:'fixture_owner',password});
  assert.equal(login.status,200);
  assert.match(login.setCookie,new RegExp(`Max-Age=${SESSION_LIFETIME_MS/1000}`));
  assert.ok(Math.abs(f.expiry()-(Date.now()+SESSION_LIFETIME_MS))<60_000);
});

test('a session in use is renewed at most once a day, and an expired one is not revived',async t=>{
  const f=await fixture(t);
  await f.request('/api/auth/login',{username:'fixture_owner',password});

  const fresh=f.expiry();
  const quiet=await f.request('/api/auth/status');
  assert.ok(quiet.data.user);
  assert.equal(quiet.setCookie,null,'a session renewed within the last day is left alone');
  assert.equal(f.expiry(),fresh);

  f.setExpiry(Date.now()+3*DAY);
  const renewed=await f.request('/api/auth/status');
  assert.match(renewed.setCookie,new RegExp(`Max-Age=${SESSION_LIFETIME_MS/1000}`));
  assert.ok(f.expiry()>Date.now()+SESSION_LIFETIME_MS-SESSION_RENEW_AFTER_MS);

  f.setExpiry(Date.now()-1000);
  const expired=await f.request('/api/auth/status');
  assert.equal(expired.setCookie,null);
  assert.ok(f.expiry()<Date.now(),'an expired session stays expired');
});

test('a paired phone is renewed with its own cookie and stays connected past the first expiry of the screen',async t=>{
  const f=await fixture(t);
  await f.request('/api/auth/login',{username:'fixture_owner',password});
  const pairing=(await f.request('/api/remote/pair',{})).data;
  const phone=f.client();
  assert.equal((await phone('/api/auth/remote/redeem',{code:pairing.code,token:pairing.token})).status,200);
  f.setExpiry(Date.now()+3*DAY);
  assert.match((await f.request('/api/auth/status')).setCookie,/Max-Age=2592000/);
  assert.match((await phone('/api/auth/status')).setCookie,/Max-Age=2592000/);
  const later=Date.now()+20*DAY;
  t.mock.method(Date,'now',()=>later);
  assert.equal((await phone('/api/remote/state?roomId='+pairing.roomId)).status,200);
});

test('signing out clears the cookie even when the same request renews it',async t=>{
  const f=await fixture(t);
  await f.request('/api/auth/login',{username:'fixture_owner',password});
  f.setExpiry(Date.now()+3*DAY);
  const out=await f.request('/api/auth/logout',{});
  assert.match(out.cookies.at(-1),/Expires=Thu, 01 Jan 1970/);
});
