const CACHE='epop-912f9c7db8adcd';
const AUDIO_CACHE='epop-audio-v1';
const AUDIO_ORIGIN='https://lsoadcuagkqahwobfrbq.supabase.co';
const AUDIO_PREFIX='/storage/v1/object/public/audio/';
const ASSETS=[
  './','./index.html','./manifest.webmanifest','./install.js','./supabase.js','./icon-192.png','./icon-512.png','./logo.svg',
  './grammar/styles/grammar.css',
  './grammar/core/data_loader.js','./grammar/core/grammar_engine.js','./grammar/core/storage.js','./grammar/core/ai_grader.js',
  './grammar/ui/utils.js','./grammar/ui/source_viewer.js','./grammar/ui/catalog_view.js','./grammar/ui/notebook_view.js','./grammar/ui/settings_view.js','./grammar/ui/lesson_view.js','./grammar/ui/mount.js',
  './grammar/data/index.json'
];
// cache:'reload' skips the browser's HTTP cache, so a new version never stores an older page.
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS.map(url=>new Request(url,{cache:'reload'}))))));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith('epop-')&&key!==CACHE&&key!==AUDIO_CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('message',event=>{
  if(event.data?.type==='ACTIVATE_UPDATE')self.skipWaiting();
  if(event.data?.type==='SHOW_TEST_NOTIFICATION'&&self.registration?.showNotification){
    const d=event.data;
    event.waitUntil(self.registration.showNotification(d.title||'日日勉強日',{
      body:d.body||'今天也花幾分鐘完成每日日文計畫吧！',
      icon:'./icon-192.png',badge:'./icon-192.png',tag:'epop-daily-reminder',renotify:true,data:{url:'./#home'}
    }));
  }
});
self.addEventListener('push',event=>{
  let payload={};
  try{payload=event.data?event.data.json():{};}catch(e){payload={body:event.data?event.data.text():''};}
  const title=payload.title||'日日勉強日';
  const options={
    body:payload.body||'今天的學習計畫還沒完成，回來維持你的連勝吧！',
    icon:'./icon-192.png',
    badge:'./icon-192.png',
    tag:payload.tag||'epop-daily-reminder',
    renotify:true,
    data:{url:payload.url||'./#home'}
  };
  event.waitUntil(self.registration.showNotification(title,options));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const target=event.notification.data?.url||'./';
  event.waitUntil((async()=>{
    const list=await self.clients?.matchAll?.({type:'window',includeUncontrolled:true})||[];
    for(const client of list){if('focus' in client)return client.focus();}
    return self.clients?.openWindow?.(target);
  })());
});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url),scope=new URL(self.registration.scope);
  if(event.request.method==='GET'&&url.origin===AUDIO_ORIGIN&&url.pathname.startsWith(AUDIO_PREFIX)){
    event.respondWith((async()=>{
      const cache=await caches.open(AUDIO_CACHE);
      const cached=await cache.match(event.request);
      if(cached)return cached;
      const response=await fetch(event.request);
      if(response&&response.ok)try{await cache.put(event.request,response.clone());}catch(e){}
      return response;
    })());
    return;
  }
  if(event.request.method!=='GET'||url.origin!==scope.origin||url.pathname.includes('/api/'))return;
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const cached=await cache.match(event.request,{ignoreSearch:true});
    if(cached)return cached;
    if(event.request.mode==='navigate')return (await cache.match('./index.html'))||fetch(event.request);
    const response=await fetch(event.request);
    if(response&&response.ok&&url.pathname.includes('/grammar/data/')&&url.pathname.endsWith('.json')){
      try{await cache.put(event.request,response.clone());}catch(e){}
    }
    return response;
  })());
});
