import test from 'node:test';
import assert from 'node:assert/strict';
import {dueMeetings,countdown,alertKey} from '../src/v3/alerts.js';
const now=Date.parse('2026-12-28T11:00:00Z'),at=min=>new Date(now+min*60000).toISOString();
const m=(id,min,extra={})=>({id,attendee_id:'me',status:'scheduled',starts_at:at(min),ends_at:at(min+30),...extra});
test('alerts start five minutes before and only for the person attending',()=>{
 const ids=(list,d)=>dueMeetings(list,'me',now,d).map(x=>x.id);
 assert.deepEqual(ids([m('later',6),m('five',5),m('one',1),m('now',0),m('late',-4),m('old',-5)]),['late','now','one','five']);
 assert.deepEqual(ids([m('other',3,{attendee_id:'x'}),m('off',3,{status:'cancelled'}),m('short',-3,{ends_at:at(-1)})]),[]);
});
test('a dismissed alert stays away, but a rescheduled meeting alerts again',()=>{
 const a=m('a',4),d={[alertKey(a)]:1};assert.equal(dueMeetings([a],'me',now,d).length,0);assert.equal(dueMeetings([{...a,starts_at:at(5)}],'me',now,d).length,1);
});
test('countdown wording',()=>{
 assert.equal(countdown(at(5),now),'Starts in 5 minutes');assert.equal(countdown(at(4.2),now),'Starts in 5 minutes');assert.equal(countdown(at(1),now),'Starts in 1 minute');assert.equal(countdown(at(0),now),'Starting now');assert.equal(countdown(at(-1),now),'Started 1 minute ago');assert.equal(countdown(at(-3),now),'Started 3 minutes ago');
});
