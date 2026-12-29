// Always tries the network first, so a new upload shows up right away. The saved copy is only used offline.
// Family data (supabase.co) is never touched or stored here.
const CACHE='ftl-1',HOSTS=['cdn.jsdelivr.net','fonts.googleapis.com','fonts.gstatic.com'];
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('ftl-')&&x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);
 if(e.request.method!=='GET'||(u.origin!==location.origin&&!HOSTS.includes(u.hostname)))return;
 const key=e.request.mode==='navigate'?new Request(self.registration.scope):e.request;
 e.respondWith(fetch(e.request).then(r=>{if(r.ok||r.type==='opaque'){const c=r.clone();e.waitUntil(caches.open(CACHE).then(x=>x.put(key,c)))}return r})
  .catch(()=>caches.match(key).then(r=>r||Response.error())))});
