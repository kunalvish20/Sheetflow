import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanLayout,layoutId} from '../server/layout.js';
test('layouts keep only known, safe settings',()=>{
 const c=cleanLayout({views:['list','evil','board'],view:'list',list:['stage','title','value','<b>'],density:'huge',labels:{stage:'  Kahan tak ',x:5},widths:{title:99999,stage:'a'},sort:[{field:'value',dir:'up'},{field:'x;drop'}],hide_empty:'yes',filters:{rules:[]},search:'x'});
 assert.deepEqual(c,{views:['list','board'],view:'list',list:['title','stage','value'],hide_empty:false,sort:[{field:'value',dir:'desc'}],labels:{stage:'Kahan tak'},widths:{title:700}});
 assert.deepEqual(cleanLayout({views:[]}),{});assert.deepEqual(cleanLayout(null??undefined),{});
});
test('each person and pipeline has one fixed layout id',()=>{
 assert.equal(layoutId('p','u'),layoutId('p','u'));assert.notEqual(layoutId('p','u'),layoutId('p','v'));assert.notEqual(layoutId('p'),layoutId('p','u'));assert.match(layoutId('p'),/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});
