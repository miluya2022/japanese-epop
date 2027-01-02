const CACHE='epop-bc984f74464cd4';
const AUDIO_CACHE='epop-audio-v1';
const AUDIO_ORIGIN='https://lsoadcuagkqahwobfrbq.supabase.co';
const AUDIO_PREFIX='/storage/v1/object/public/audio/';
const ASSETS=[
  './','./index.html','./manifest.webmanifest','./install.js','./supabase.js','./icon-192.png','./icon-512.png','./logo.svg','./compare.json',
  './grammar/styles/grammar.css',
  './grammar/core/data_loader.js','./grammar/core/grammar_engine.js','./grammar/core/storage.js','./grammar/core/ai_grader.js',
  './grammar/ui/utils.js','./grammar/ui/source_viewer.js','./grammar/ui/catalog_view.js','./grammar/ui/notebook_view.js','./grammar/ui/settings_view.js','./grammar/ui/lesson_view.js','./grammar/ui/mount.js',
  './grammar/data/index.json'
];
// SHA-256 of every file of this version, written by tools/build.py.
const HASHES={"index.html": "e9a0165abb3ef733c6869b0b870e849ae1099c121a69a2bd41271981f02aba14", "supabase.js": "ee3be8de192b97cb1d73d1e95d6b82bb1f6b658c0f97c4ef757fc331996ed3d3", "install.js": "bfd89823d084da0c501b40e763b18e098f17651d22213ffdbbf24f25033e4c33", "manifest.webmanifest": "bd3f55a7392ccb05127ae708dffb8d507018a2838dbd6de81227e92f18d81b04", "icon-192.png": "285b9bfb5fa89af235c268ed526d23daf7208440723f165aa3e55c5f3b5a2712", "icon-512.png": "9b528855ae52781af9b3a295a5718880a31cc87c1947d5f14392b9ecd1e57fcf", "logo.svg": "a0a3fe9ecb810ed60736be885ff89d91defbe377508ab4a84e0aad9511fa6e57", "compare.json": "797ad1c0919fe4b215a06969133156d60e3eacc4190831ebd68991741741969a", "grammar/core/ai_grader.js": "885c114e97030b424e8f93438f7790d86c80104b5010b4218986f42087a2019d", "grammar/core/data_loader.js": "55c5079aaccb372bfa8a26816a664167fc3c058d5ac5e701f4450a4fef4eef11", "grammar/core/grammar_engine.js": "1f8a669c304422dbbe824ca5de14bb07f4e6c5ae4948d51a610e9e0643aae482", "grammar/core/storage.js": "40059aaf7a860a45727f19a9038bb4af957d117422c0f4fc40a92f07bb3f4bb4", "grammar/data/index.json": "ecf8f7fc870c37bf00e41fe882b91a253efdf0c90113e5e1b740c6596c8b4d7b", "grammar/data/n1.json": "fbd1e760494b531044af60c57b025274010852e46af10f479714cca65824626d", "grammar/data/n2.json": "8f0cb709299e8da650899ddaf55879f6e6fe2df6d5dfeb25210b5683276f659d", "grammar/data/n3.json": "957511817a0ae7ea59aa993171ed76725c5304d01b954fbf33bd7f35f7b124b0", "grammar/data/n4.json": "c01ed96743706a9208b3c2c85a698ddf776f9fbc262b1879feca61cf63388114", "grammar/data/n5.json": "274aa9e7adff81e65bf949a8ccf61e4885dab848bf73471539fe162ddad7f5b0", "grammar/styles/grammar.css": "384bba9fa1bf27006695238cfd9e95f9ac69e0aa082d7e93449b78bd29f3a607", "grammar/ui/app.js": "bdabb291d6eddd1f4418a375e919635bde130350705eeac81efbba9916dfe7b8", "grammar/ui/catalog_view.js": "ea3e39391ec385a316986a0e3376b31e23c9cfb1bf43b3c30c1c09568106661b", "grammar/ui/lesson_view.js": "6553b3b781d3057ec983590dac4adf4251c2de8f184992535277c758b38e5759", "grammar/ui/mount.js": "45af2d2fa9f22d2c5a2fb5906ee047cd62cea24f3ca3f7e24f1aedff33cbca2b", "grammar/ui/notebook_view.js": "1c6a98d4f5c0fa96a1c9257e39540b7458e28f8c78103fc2e0820d9923ac07a2", "grammar/ui/settings_view.js": "1693089d4794c23d6672fdb0474bcb6addfea19c43582109026e56ca1afadd43", "grammar/ui/source_viewer.js": "b64756f83fd910038abf77d839530e1b51948b1317246d94ed6f24697f66a3a0", "grammar/ui/utils.js": "d2632eb274a1a8bf0f9eca1eab467f072155588fb39335207e7a2b0f9603e6e1"};
// cache:'reload' skips the browser's HTTP cache, and the hash catches a CDN that still serves an older file.
// When no right copy is found the install fails: the old version keeps working and the browser tries again later.
async function download(cache,url){
  const name=url.slice(2)||'index.html';
  for(const address of [url,url+'?v=bc984f74464cd4']){
    const response=await fetch(new Request(address,{cache:'reload'}));
    if(!response.ok)continue;
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer()));
    if([...digest].map(b=>b.toString(16).padStart(2,'0')).join('')===HASHES[name])return cache.put(url,response);
  }
  throw new Error('Not the file of this version: '+name);
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await Promise.all(ASSETS.map(url=>download(cache,url)));
  // Grammar levels already used offline are downloaded again for this version; a failure does not stop the update.
  for(const key of await caches.keys()){
    if(!key.startsWith('epop-')||key===CACHE||key===AUDIO_CACHE)continue;
    const old=await caches.open(key);
    for(const level of ['n1','n2','n3','n4','n5']){
      const url=`./grammar/data/${level}.json`;
      try{if(await old.match(url)&&!await cache.match(url))await download(cache,url);}catch(e){}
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
