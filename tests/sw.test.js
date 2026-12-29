// The service worker file itself, run with a stand-in for the browser's worker environment.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const load=tabs=>{const on={},shown=[],opened=[],self={location:{origin:'https://crm.test'},addEventListener:(k,f)=>on[k]=f,registration:{showNotification:async(t,o)=>shown.push([t,o])},clients:{matchAll:async()=>tabs,openWindow:async u=>opened.push(u)}};vm.runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL,caches:{},fetch});const fire=async(k,e)=>{let p;on[k]({waitUntil:x=>p=x,...e});await p;};return {fire,shown,opened};};
const data=o=>({data:{json:()=>o}}),tab=(focused,said=[])=>({url:'https://crm.test/#/leads',focused,visibilityState:'visible',postMessage:m=>said.push(m),focus:async()=>said.push('focus')});
test('push shows a notification unless SheetFlow is in front, and never opens another site',async()=>{
 let w=load([]);await w.fire('push',data({title:'Ana in General',body:'Hi',tag:'chat-1',url:'/#/chat?group=1'}));assert.equal(w.shown[0][0],'Ana in General');assert.equal(w.shown[0][1].data.page,'/#/chat?group=1');assert.equal(w.shown[0][1].renotify,true);
 await w.fire('push',data({title:'x',url:'https://evil.test/'}));assert.equal(w.shown[1][1].data.page,'/');await w.fire('push',data({}));assert.equal(w.shown.length,2);w=load([tab(true)]);await w.fire('push',data({title:'x'}));assert.equal(w.shown.length,0);
});
test('clicking opens the exact message, in the open tab when there is one; meeting alerts still work',async()=>{
 const said=[],click=(w,page,extra={})=>w.fire('notificationclick',{notification:{close(){},data:{page,...extra}},...extra.e});let w=load([tab(false,said)]);await click(w,'/#/chat?message=1');assert.deepEqual(JSON.parse(JSON.stringify(said)),[{type:'sf-open',url:'/#/chat?message=1'},'focus']);
 w=load([]);await click(w,'/#/chat');assert.deepEqual(w.opened,['/#/chat']);await click(w,'/#/meetings',{join:'/meet/x',e:{action:'join'}});assert.equal(w.opened[1],'/meet/x');
});
