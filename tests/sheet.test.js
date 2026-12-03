import test from 'node:test';import assert from 'node:assert/strict';import {parseSheet} from '../server/sheet.js';
test('dynamic headers, mapping and phone formatting',()=>{const r=parseSheet([['Full Name','Mobile Number','Email Address','Budget'],['A','+91 9876543210','a@example.com','5000']]);assert.equal(r.rows[0].phone,'+91 9876543210');assert.deepEqual(r.rows[0].custom_fields,{Budget:'5000'});});
test('stable id survives reordering and changed email',()=>{let a=parseSheet([['Lead ID','Email'],['1','a@x.com'],['2','b@x.com']]);let b=parseSheet([['Lead ID','Email','City'],['2','c@x.com','Pune'],['1','d@x.com','Bhilai']]);assert.equal(a.rows[0].source_key,b.rows[1].source_key);});
test('dedup and skips',()=>{let r=parseSheet([['Email','Name'],['A@x.com','A'],['a@x.com','B'],['','No identifier']]);assert.equal(r.rows.length,1);assert.equal(r.duplicates,1);assert.equal(r.skipped,1);});
test('explicit mapping and removed header',()=>{assert.equal(parseSheet([['Contact','Mail'],['A','a@x.com']],{name:'Contact'}).rows[0].name,'A');assert.throws(()=>parseSheet([['Mail']],{name:'Contact'}),/missing/);});
test('duplicate header rejected',()=>assert.throws(()=>parseSheet([['Name','Name']]),/Duplicate/));
test('different source tabs do not collide',()=>assert.notEqual(parseSheet([['ID'],['x']],{},'a').rows[0].source_key,parseSheet([['ID'],['x']],{},'b').rows[0].source_key));
