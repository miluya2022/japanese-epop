const CACHE='epop-17d930e0078c92';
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
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll(ASSETS.map(url=>new Request(url,{cache:'reload'})));
  // Grammar levels already used offline are downloaded again for this version; a failure does not stop the update.
  for(const key of await caches.keys()){
    if(!key.startsWith('epop-')||key===CACHE||key===AUDIO_CACHE)continue;
    const old=await caches.open(key);
    for(const level of ['n1','n2','n3','n4','n5']){
      const url=`./grammar/data/${level}.json`;
      try{if(await old.match(url)&&!await cache.match(url))await cache.addAll([new Request(url,{cache:'reload'})]);}catch(e){}
    }
  }
})()));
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
// About 15 KB per clip; the oldest ones make room so clips never crowd out saved answers.
const AUDIO_LIMIT=3000;
async function trimAudio(cache){
  const keys=await cache.keys();
  for(const key of keys.slice(0,Math.max(0,keys.length-AUDIO_LIMIT)))await cache.delete(key);
}
// Safari only plays a clip when a range request gets a 206 answer.
async function partial(response,range){
  const m=/^bytes=(\d*)-(\d*)$/.exec(range||'');
  if(!m||(!m[1]&&!m[2]))return response;
  const body=await response.arrayBuffer(),size=body.byteLength,type=response.headers.get('content-type')||'audio/mp4';
  const start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2])),end=m[1]&&m[2]?Math.min(size-1,Number(m[2])):size-1;
  if(start>end)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
  return new Response(body.slice(start,end+1),{status:206,headers:{'Content-Type':type,'Content-Length':String(end-start+1),'Content-Range':`bytes ${start}-${end}/${size}`,'Accept-Ranges':'bytes'}});
}
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url),scope=new URL(self.registration.scope);
  if(event.request.method==='GET'&&url.origin===AUDIO_ORIGIN&&url.pathname.startsWith(AUDIO_PREFIX)){
    event.respondWith((async()=>{
      const cache=await caches.open(AUDIO_CACHE);
      const range=event.request.headers?.get?.('range');
      const cached=await cache.match(url.href);
      if(cached)return partial(cached,range);
      // <audio> asks without CORS and for a byte range; neither answer can be cached, so fetch the whole clip instead.
      let response=null;
      try{response=await fetch(url.href,{mode:'cors',credentials:'omit'});}catch(e){}
      if(!response||response.status!==200)return fetch(event.request);
      try{await cache.put(url.href,response.clone());await trimAudio(cache);}catch(e){}
      return partial(response,range);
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
