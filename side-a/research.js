// Public reference material only. Never cache the request object or an album
// model (it may carry private notes). Shelf and song saves do not await this.
(() => {
  const week=604800000;
  const pending=new Map(), memory=new Map(), queue=new Map(), seen=new Set();
  let db, timer, scanning, busy=false, retries=0;
  function database() {
    if(!window.indexedDB)return Promise.resolve(null);
    if(!db)db=new Promise(resolve=>{
      let req;
      try { req=indexedDB.open("eg-listening-library",1); } catch { resolve(null);return; }
      req.onupgradeneeded=()=>req.result.createObjectStore("pages");
      req.onerror=req.onblocked=()=>resolve(null);
      req.onsuccess=()=>resolve(req.result);
    });
    return db;
  }
  async function use(action) {
    const d=await database();
    return d && new Promise(resolve=>{
      try {
        const r=action(d.transaction("pages","readwrite").objectStore("pages"));
        r.onsuccess=()=>resolve(r.result);
        r.onerror=()=>resolve(null);
      }catch{resolve(null);}
    });
  }
  function params(q) {
    const out={};
    for(const k of ["artist","title","release","listed","track","person"])
      if(q[k]!=null && String(q[k]).trim())out[k]=String(q[k]).trim().slice(0,180);
    return out;
  }
  function albumQuery(a){
    const release=a.pressingUnconfirmed?"":shelfIdentity(a).release||"";
    return params({artist:a.artist,title:a.title,release,listed:a.tracks?.length?"1":"0"});
  }
  const cacheKey=q=>"research-v2/"+JSON.stringify(q);
  const remember=(id,entry)=>{
    memory.set(id,entry);
    if(memory.size>100)memory.delete(memory.keys().next().value);
  };
  const online=()=>navigator.onLine!==false && canCallCloudApi();
  async function read(q,id){
    const cached=memory.get(id)||await use(store=>store.get(id));
    if(cached && (Date.now()<cached.until || !online())){
      remember(id,cached);return cached.result;
    }
    if(!online())return {};
    try{
      const r=await fetch("/.netlify/functions/session?"+new URLSearchParams(q),{signal:AbortSignal.timeout(16000)});
      if(!r.ok)return cached?.result||{};
      const result=await r.json();
      if(!result.ok&&cached?.result?.ok)return cached.result;
      const entry={result,until:Date.now()+(result.ok?week:3600000)};
      remember(id,entry);
      void use(store=>store.put(entry,id));
      return result;
    }catch{return cached?.result||{};}
  }
  function get(input){
    const q=params(input),id=cacheKey(q);
    if(!q.artist||!q.title)return Promise.resolve({});
    if(!pending.has(id))pending.set(id,read(q,id).catch(()=>({})).finally(()=>pending.delete(id)));
    return pending.get(id);
  }
  function schedule(delay=1500){
    if(timer||busy||!queue.size||document.hidden||!online()||navigator.connection?.saveData)return;
    timer=setTimeout(run,delay);
  }
  function enqueue(a,track="",back=false){
    if(!a?.artist||!a.title)return;
    const q=albumQuery(a), id=cacheKey(q);
    if(!back||!seen.has(id)){
      seen.add(id);
      const item={q,owner:state.username,attempts:0};
      if(!back){
        // An individual save goes ahead of older imports.
        const rest=Array.from(queue);
        queue.clear();queue.set(id,item);
        for(const [k,v] of rest)if(k!==id)queue.set(k,v);
      }else queue.set(id,item);
    }
    if(track){
      const x=params({artist:a.artist,title:a.title,track});
      if(!seen.has(cacheKey(x))){
        seen.add(cacheKey(x));queue.set(cacheKey(x),{q:x,owner:state.username,attempts:0});
      }
    }
    schedule();
  }
  async function run(){
    timer=null;
    if(busy||!online()||document.hidden||navigator.connection?.saveData)return;
    busy=true;
    // Skip up to 15 already-cached pages on a tick. Only one network job in flight.
    try{
      for(let i=0;i<15&&queue.size;i++){
        const [id,work]=queue.entries().next().value;
        queue.delete(id);
        if(work.owner!==state.username)continue;
        const cached=memory.get(id)||await use(store=>store.get(id));
        if(cached&&Date.now()<cached.until){remember(id,cached);continue;}
        const result=await get(work.q);
        if(result.ok===undefined&&work.attempts++<2){
          queue.set(id,work); retries=Math.min(5,retries+1);
        }else retries=0;
        break;
      }
    }finally{busy=false;schedule(Math.min(90000,4200*2**retries));}
  }
  let owner;
  function scan(){
    clearTimeout(scanning);
    scanning=setTimeout(()=>{
      if(owner!==state.username){
        owner=state.username; seen.clear();
        for(const [k,v] of queue)if(v.owner!==owner)queue.delete(k);
      }
      for(const id of state.crateIds)enqueue(ALBUMS[id],"",true);
      for(const row of window.egSongs?.list?.()||[])enqueue(row,row.track,true);
      schedule();
    },2500);
  }
  window.addEventListener("online",()=>schedule());
  document.addEventListener("visibilitychange",()=>schedule());
  window.egResearch={get,scan,enqueue,albumQuery};
})();
