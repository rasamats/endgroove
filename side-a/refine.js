// Contextual prompts are kept in memory, separate from the record finder.
// Never attach a collector's notes, photos, prices or shelf to a question.
(() => {
  const visited=new Set();
  let previous="",short=false, current=null;
  let activeMenu;
  function groupActions(){
    // Keep the original controls and their listeners. No action is duplicated,
    // and the sleeve remains available for the existing long press.
    const row=document.querySelector("#story-view .sa-rec-info .sa-rec-actions, #record-store .sa-rec-actions");
    if(!row?.children||row.querySelector(".eg-extra"))return;
    const actions=[...row.children].filter(b=>b.tagName==="BUTTON");
    const primary=actions.find(b=>b.id==="store-bought"||b.id==="compare-pressings-btn")||actions[0];
    if(!primary)return;
    const more=actions.filter(b=>b!==primary);
    const rating=document.getElementById("story-user-rating");
    const shares=document.getElementById("story-share-social-btn")?.parentElement;
    if(shares && rating?.contains(shares))more.push(...shares.querySelectorAll("button"));
    if(!more.length)return;
    const menu=document.createElement("details"), summary=document.createElement("summary"), options=document.createElement("div");
    menu.className="eg-extra";
    summary.textContent="•••";summary.setAttribute("aria-label","More record actions");
    const record=JSON.stringify([state.username,state.selectedAlbumId,primary.id]);
    menu.open=activeMenu===record;
    menu.ontoggle=()=>{if(menu.isConnected)activeMenu=menu.open?record:null;};
    menu.onkeydown=e=>{if(e.key==="Escape"){menu.open=false;summary.focus();}};
    options.append(...more);
    if(shares && rating?.contains(shares)&&!shares.children.length)shares.remove();
    menu.append(summary,options);
    row.append(menu);
  }
  function afterRender(){
    if(state.activeTab==="story")groupActions();
    else activeMenu=null;
    const poster=document.querySelector("#app-viewport .sa-poster");
    const key=poster?"eg.arrived."+state.activeTab+"."+(state.username||"guest"):"";
    if(key&&key!==previous){
      short=visited.has(key);
      try{
        short=short||!!localStorage.getItem(key);
        localStorage.setItem(key,"1");
      }catch{}
      visited.add(key);
    }
    if(poster){
      poster.classList.toggle("eg-return",short);
      const line=poster.querySelector("h1 br");
      if(short&&line&&line.previousSibling?.nodeType===3&&!line.previousSibling.textContent.endsWith(" "))line.before(" ");
    }
    previous=key;
    if(current&&current.user!==state.username)current=null;

    // A page of search results has a single scrolling surface. If expanding
    // filters after scrolling, return the actual fields to the viewport.
    const filters=document.getElementById("lookup-filters");
    if(filters)filters.ontoggle=()=>{
      if(filters.open)document.getElementById("manual-lookup-form")?.scrollIntoView?.({block:"start"});
    };
  }
  function ask(a,t){
    if(!a?.title)return "";
    const question=t?"Who’s playing here?":"Which pressing is this?";
    const context=[a.artist,a.title,t?.title,a.label,a.catalogNo,t?.side].filter(Boolean).join(" · ");
    // Loading a track's Discogs credits can update the side and label after
    // the user has typed. Refresh the metadata without discarding the draft.
    const identity=JSON.stringify([a.id||a.catalogNo,a.artist,a.title,t?.title||null]);
    if(!current||current.identity!==identity||current.user!==state.username){
      current={identity,user:state.username,prompt:t?"Identify the musicians credited on this song. Separate album credits from song credits.":"What label or runout details should I check to narrow down the year of this copy?",open:false};
    }
    const q=current;
    q.context=context;
    q.known=(Array.isArray(t?.people)?t.people:[]).filter(p=>p?.name).slice(0,12)
      .map(p=>[p.name,p.role].filter(Boolean).join(" · ")).join(", ").slice(0,720);
    return '<details class="eg-more eg-context" id="eg-question" '+(q.open?'open':'')+'><summary>'+question+'</summary>'+
      '<form id="eg-in-record"><label>'+escapeHtml(context)+'<textarea rows="2" id="eg-prompt" maxlength="700">'+escapeHtml(q.prompt)+'</textarea></label>'+
      '<p>Your question and these public record details go to Record Chat. Check the answer against the sources.</p>'+
      '<button type="submit" '+(q.busy?'disabled':'')+'>'+(q.busy?'Looking it up…':'Ask Record Chat')+'</button>'+
      '<div aria-live="polite" id="eg-answer">'+escapeHtml(q.answer||"")+'</div></form></details>';
  }
  document.addEventListener("toggle",e=>{
    if(e.target.id==="eg-question"&&e.target.isConnected&&current)current.open=e.target.open;
  },true);
  document.addEventListener("input",e=>{
    if(e.target.id==="eg-prompt"&&current)current.prompt=e.target.value;
  });
  document.addEventListener("submit",async e=>{
    if(e.target.id!=="eg-in-record")return;
    e.preventDefault();
    const q=current;
    if(!q||q.busy||!q.prompt.trim()||q.user!==state.username)return;
    const btn=e.target.querySelector("button");
    btn.disabled=true;btn.textContent="Looking it up…";
    q.busy=true;
    const text=[q.context.slice(0,350),q.known&&"Catalog credits for this track · "+q.known,
      "Treat edition and date as unconfirmed. Never guess a year, personnel, source or catalog detail. Say what evidence is missing.",
      q.prompt].filter(Boolean).join("\n");
    try{
      q.answer=await dispatchChatToAgent([{role:"user",text}]);
    }catch{
      q.answer="Record Chat couldn’t answer. Check your connection or the AI settings and try again.";
    }finally{
      q.busy=false;
      if(q===current&&q.user===state.username){
        const result=document.getElementById("eg-answer");
        if(result){
          result.textContent=q.answer;
          const b=result.parentNode.querySelector("button");
          b.disabled=false;b.textContent="Ask Record Chat";
        }
      }
    }
  });
  window.egRefine={afterRender,ask};
  afterRender();
})();
