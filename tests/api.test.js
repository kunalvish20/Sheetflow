import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import app from '../api/[...path].js';

test('Vercel API entry serves JSON routes without starting the background worker',async()=>{
 const server=app.listen(0,'127.0.0.1');
 try{
  await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  const health=await fetch(base+'/api/health');
  assert.equal(health.status,200);
  assert.match(health.headers.get('content-type'),/application\/json/);
  assert.equal(typeof (await health.json()).configured,'boolean');
  const unknown=await fetch(base+'/api/not-a-route');
  assert.equal(unknown.status,404);
  assert.equal((await unknown.json()).error,'Unknown API route');
  const cron=await fetch(base+'/api/cron');
  assert.equal(cron.status,401);
  assert.equal((await cron.json()).error,'Unauthorized');
 }finally{server.close();}
});
