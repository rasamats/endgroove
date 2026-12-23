// Public reference material only. Never cache the request object or an album
// model (it may carry private notes). Shelf and song saves do not await this.
(() => {
  const day=86400000,week=7*day;
  const pending=new Map(), memory=new Map(), queue=new Map(), sent=new Map(), people=new Map();
  let db, timer, scanning, busy=false, retries=0, owner;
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
  const cacheKey=q=>"research-v3/"+JSON.stringify(q);
  const remember=(id,entry)=>{
    memory.set(id,entry);
    if(memory.size>100)memory.delete(memory.keys().next().value);
  };
  const online=()=>navigator.onLine!==false && canCallCloudApi();
  const publication=q=>params({artist:q.artist,title:q.title,release:q.release});
  const bookId=q=>"book/"+JSON.stringify(publication(q));
  function indexPeople(q,data){
    if(!data)return;
    const found=new Map();
    for(const person of [...(data.people||[]),...(data.tracks||[]).flatMap(t=>t.people||[])]){
      if(person.name)found.set([person.id,person.name,person.role].join("/"),person);
    }
    people.set(bookId(q),Array.from(found.values()));
  }
  async function archive(q){
    try{
      const r=await fetch("/.netlify/functions/archive?"+new URLSearchParams(publication(q)),{
        credentials:"omit",signal:AbortSignal.timeout(5000)
      });
      return r.ok?await r.json():{};
    }catch{return {};}
  }
  async function read(q,id){
    const cached=memory.get(id)||await use(store=>store.get(id));
    if(cached && (Date.now()<cached.until || !online())){
      remember(id,cached);return cached.result;
    }
    if(!online())return {};
    try{
      const book=!q.track&&!q.person;
      const saved=book?await archive(q):{};
      let result=saved;
      if(!saved.ok){
        const r=await fetch("/.netlify/functions/session?"+new URLSearchParams(q),{signal:AbortSignal.timeout(16000)});
        if(!r.ok)return cached?.result||{};
        result=await r.json();
        if(saved.state==="researching")result.researching=true;
      }
      if(!result.ok&&cached?.result?.ok)return cached.result;
      if(book)indexPeople(q,result.data);
      // Never hide a freshly published book behind a week-old live lookup.
      const ttl=saved.ok?day:book?45000:result.ok?week:3600000;
      const entry={result,until:Date.now()+ttl};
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
  // A receipt acknowledges dispatch, never completion. The public result is
  // read independently. Rebuild unsent work from the durable shelf and songs.
  function enabled(){
    try{return localStorage.getItem("eg.autoHistory")!=="off";}catch{return true;}
  }
  function setting(on){
    try{localStorage.setItem("eg.autoHistory",on?"on":"off");}catch{return;}
    if(on)scan();else {queue.clear();clearTimeout(timer);timer=null;}
  }
  function schedule(delay=1200){
    if(timer||busy||!queue.size||document.hidden||!online()||navigator.connection?.saveData||!enabled())return;
    timer=setTimeout(run,delay);
  }
  function enqueue(a){
    if(!a?.artist||!a.title||!enabled())return;
    const q=publication(albumQuery(a)),id=bookId(q);
    if(sent.get(id)>Date.now())return;
    queue.set(id,q);
    if(online()&&!navigator.connection?.saveData)void dispatch([[id,q]]);
  }
  async function dispatch(batch){
    if(!batch.length)return;
    for(const [id] of batch){queue.delete(id);sent.set(id,Date.now()+30000);}
    try{
      const r=await fetch("/.netlify/functions/research-background",{
        method:"POST",keepalive:true,credentials:"omit",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({records:batch.map(([,q])=>q)}),signal:AbortSignal.timeout(18000)
      });
      if(r.status!==202)throw new Error("Request not accepted");
      retries=0;
      for(const [id] of batch){
        const until=Date.now()+day;
        sent.set(id,until);
        void use(store=>store.put({until},id));
      }
    }catch{
      retries=Math.min(6,retries+1);
      for(const [id,q] of batch){sent.delete(id);if(enabled())queue.set(id,q);}
      schedule(5000*2**retries);
    }
  }
  async function run(){
    timer=null;
    if(busy||!online()||document.hidden||navigator.connection?.saveData||!enabled())return;
    busy=true;
    try{
      const batch=[];
      for(const [id,q] of Array.from(queue).slice(0,48)){
        const receipt=await use(store=>store.get(id));
        if(queue.get(id)!==q)continue;
        if(receipt?.until>Date.now()){
          sent.set(id,receipt.until);queue.delete(id);continue;
        }
        batch.push([id,q]);
        if(batch.length===6)break;
      }
      if(enabled()&&batch.every(([id,q])=>queue.get(id)===q))await dispatch(batch);
    }finally{
      busy=false;schedule(retries?5000*2**retries:10000);
    }
  }
  function scan(){
    clearTimeout(scanning);
    if(owner!==state.username){owner=state.username;queue.clear();}
    if(!enabled())return;
    scanning=setTimeout(()=>{
      const wanted=new Set();
      for(const a of [...state.crateIds.map(id=>ALBUMS[id]),...(window.egSongs?.list?.()||[])]){
        if(!a?.artist||!a.title)continue;
        const q=publication(albumQuery(a)), id=bookId(q);
        wanted.add(id);
        if(!(sent.get(id)>Date.now())&&!queue.has(id))queue.set(id,q);
      }
      for(const id of queue.keys())if(!wanted.has(id))queue.delete(id);
      schedule(10);
    },350);
  }
  // Catalog credits stay on this device. Only the record identifiers are
  // sent to the public cache, never the name of the musician being compared.
  async function creditsFor(rows,keepGoing,changed){
    const unique=new Map(rows.filter(a=>a?.artist&&a.title).map(a=>[bookId(albumQuery(a)),a]));
    const todo=Array.from(unique).filter(([id])=>!people.has(id));
    for(let i=0;i<todo.length&&keepGoing();i+=3){
      await Promise.all(todo.slice(i,i+3).map(async ([id,a])=>{
        const q=albumQuery(a);
        const cached=memory.get(cacheKey(q))||await use(store=>store.get(cacheKey(q)));
        if(cached?.result?.data)indexPeople(q,cached.result.data);
        else if(online()&&keepGoing()&&!navigator.connection?.saveData){
          const result=await archive(q);
          if(result.ok)indexPeople(q,result.data);
        }
      }));
      if(keepGoing()&&i%12===0)changed();
    }
    if(keepGoing())changed();
  }
  window.addEventListener("online",()=>schedule());
  document.addEventListener("visibilitychange",()=>schedule());
  function invalidate(a){
    const id=cacheKey(albumQuery(a));
    memory.set(id,{until:0,result:{}});
  }
  window.egResearch={get,scan,enqueue,albumQuery,enabled,setting,creditsFor,invalidate,
    people:a=>people.get(bookId(albumQuery(a)))||[]};
})();
