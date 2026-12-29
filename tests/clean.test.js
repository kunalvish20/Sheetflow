import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanPhone,cleanEmail,cleanDate,cleanNumber,cleanRow} from '../server/clean.js';
import {planAssignments} from '../server/plan.js';
import {slugify,contentMatches} from '../server/v3.js';
import {permsFor,OPEN} from '../server/access.js';
import {isMeetUrl} from '../server/google.js';

test('Indian numbers become +91 and international numbers keep their own code',()=>{
 for(const v of ['9876543210','098765 43210','+91 98765-43210','919876543210','0091 9876543210','9876543210.0',"'9876543210"])assert.equal(cleanPhone(v).phone,'+919876543210',v);
 assert.equal(cleanPhone('+1 415 555 2671').phone,'+14155552671');assert.equal(cleanPhone('+44 20 7946 0958').phone,'+442079460958');
 for(const v of ['9.87654E+11','12345','abc','0000000000'])assert.equal(cleanPhone(v).ok,false,v);assert.equal(cleanPhone('').ok,true);
});
test('email, date and number cleaning',()=>{
 assert.equal(cleanEmail('  A@X.Com ').email,'a@x.com');assert.equal(cleanEmail('bad@x').ok,false);
 assert.equal(cleanDate('31/12/2026').value,'2026-12-31');assert.equal(cleanDate('5 Jan 2027').value,'2027-01-05');assert.equal(cleanDate('31/02/2026').ok,false);
 assert.equal(cleanNumber('₹ 1,25,000').value,125000);assert.equal(cleanNumber('abc').ok,false);
 const r=cleanRow({row_no:1,name:'  Asha   Rao ',phone:'9876543210',custom_fields:{Budget:' 5 lakh ',Joined:'01/02/2026'}},{types:{Joined:'date'},required:['company']});
 assert.equal(r.name,'Asha Rao');assert.equal(r.custom_fields.Joined,'2026-02-01');assert.match(r.error,/company is missing/);
});
test('assignment plans: equal, round robin, workload, leave',()=>{
 const leads=Array.from({length:10},(_,i)=>({id:'l'+i,owner_id:'x'})),members=[{id:'a',leads:0},{id:'b',leads:5},{id:'c',leads:0,away:true}];
 const n=(mode,who=members)=>planAssignments({leads,members:who,mode}).summary.map(s=>s.total);
 assert.deepEqual(n('equal'),[5,5]);assert.deepEqual(n('round_robin'),[5,5]);assert.deepEqual(n('workload'),[8,2]);assert.deepEqual(n('single'),[10,0]);
 assert.deepEqual(planAssignments({leads,members,mode:'equal'}).skipped,['c']);assert.throws(()=>planAssignments({leads,members:[members[2]],mode:'equal'}),/away/);
});
test('safe slugs, permissions, file checks and meeting links',()=>{
 assert.equal(slugify('Paytm  (One97) Ltd.'),'paytm-one97-ltd');assert.equal(slugify('पेटीएम'),'');
 assert.ok(permsFor('admin',{admin:{export:false}}).includes('export'));assert.ok(!permsFor('sales',{sales:{export:false}}).includes('export'));assert.deepEqual(permsFor('member'),OPEN);
 assert.equal(contentMatches('pdf',Buffer.from('%PDF-1.7')),true);assert.equal(contentMatches('pdf',Buffer.from('<html>')),false);
 assert.equal(isMeetUrl('https://meet.google.com/abc-defg-hij'),true);for(const u of ['https://meet.google.com.evil.test/abc','http://meet.google.com/abc-defg-hij','https://evil.test/?https://meet.google.com/abc','javascript:alert(1)'])assert.equal(isMeetUrl(u),false,u);
});
