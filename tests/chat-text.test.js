import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'vite';
test('message box commands, search and safe text',async()=>{
 const vite=await createServer({optimizeDeps:{noDiscovery:true,include:[]},server:{middlewareMode:true,hmr:false,ws:false},appType:'custom',logLevel:'error'});
 try{
  const t=await vite.ssrLoadModule('/src/v3/chat-text.jsx'),{renderToStaticMarkup:html}=await import('react-dom/server'),{createElement:h}=await import('react');
  assert.deepEqual(t.readComposer('/'),{kind:'command',q:''});assert.deepEqual(t.readComposer('/resources onboarding'),{kind:'resource',share:false,q:'onboarding'});assert.equal(t.readComposer('/resource ').share,true);assert.deepEqual(t.readComposer('hi @ra',6),{kind:'mention',q:'ra',from:3});assert.equal(t.readComposer('mail a@b',8),null);assert.equal(t.readComposer('and/or'),null);
  const list=[{title:'Guide',tags:['onboarding'],access:'team'},{title:'Onboarding plan',tags:[],access:'team'},{title:'Onboarding draft',tags:[],status:'draft'},{title:'Onboarding mine',tags:[],access:'private'}];assert.deepEqual(t.findResources(list,'onboarding').map(r=>r.title),['Onboarding plan','Guide']);
  const show=text=>html(h(t.RichText,{text,me:'1',members:[{id:'1',name:'Rahul Mehta',email:'rahul@x.test'}]}));
  assert.equal(show('<script>alert(1)</script>'),'&lt;script&gt;alert(1)&lt;/script&gt;');assert.equal(show('hey @rahul.'),'hey <mark class="me" title="Rahul Mehta">@rahul</mark>.');assert.match(show('see https://x.test/a).'),/<a href="https:\/\/x\.test\/a" target="_blank" rel="noopener noreferrer nofollow">https:\/\/x\.test\/a<\/a>\)\./);assert.ok(!show('javascript:alert(1) data:text/html,x a@rahul').includes('<'));
 }finally{await vite.close();}
});
