import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const code=ts.transpileModule(readFileSync(new URL('../src/seeker-time.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText
  .replace("from './live-tv'","from 'data:text/javascript,export const clock=seconds=>new Date(seconds*1000).toISOString().slice(11,16)'");
const {endLabel,time}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const now=Date.UTC(2026,0,1,22,0,0);

test('times show hours only when needed',()=>{
  assert.equal(time(742),'12:22');
  assert.equal(time(4332),'1:12:12');
  assert.equal(time(-3),'0:00');
});

test('the end time shows the total, the time left or the finish time at the current speed',()=>{
  assert.equal(endLabel('total',742,1470,1,now),'24:30');
  assert.equal(endLabel('left',742,1470,1,now),'−12:08');
  assert.equal(endLabel('ends',270,1470,1,now),'Ends 22:20');
  assert.equal(endLabel('ends',270,1470,2,now),'Ends 22:10');
  assert.equal(endLabel('left',1500,1470,1,now),'−0:00');
});
