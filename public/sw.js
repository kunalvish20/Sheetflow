const CACHE='sheetflow-shell-v3';
const SHELL=['/','/icon.svg','/manifest.webmanifest'];
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting()));});
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/')||url.pathname.startsWith('/meet/'))return;
 if(req.mode==='navigate'){event.respondWith(fetch(req).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put('/',copy));}return response;}).catch(()=>caches.match('/')));return;}
 if(url.pathname.startsWith('/assets/')||SHELL.includes(url.pathname)){event.respondWith(caches.match(req).then(cached=>cached||fetch(req).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(req,copy));}return response;})));}
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();const data=event.notification.data||{};
 event.waitUntil((async()=>{
  if(event.action==='join'&&data.join)return self.clients.openWindow(data.join);
  const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true}),tab=tabs.find(c=>new URL(c.url).origin===self.location.origin&&!new URL(c.url).pathname.startsWith('/meet/'));
  if(tab&&data.page)tab.postMessage({type:'sf-open',url:data.page});
  return tab?tab.focus():self.clients.openWindow(data.page||'/');
 })());
});

// Push notifications sent by the server. When SheetFlow is open and in front, the page shows its own.
self.addEventListener('push',event=>{
 let n={};try{n=event.data?.json()||{};}catch{/* an unreadable message is ignored below */}if(!n.title)return;
 event.waitUntil((async()=>{
  const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});if(tabs.some(c=>c.focused&&c.visibilityState==='visible'))return;
  const url=typeof n.url==='string'&&n.url.startsWith('/#/')?n.url:'/';
  await self.registration.showNotification(n.title,{body:n.body||'',icon:'/icon.svg',badge:'/icon.svg',tag:n.tag,renotify:!!n.tag&&!n.silent,silent:!!n.silent,data:{page:url}});
 })());
});
