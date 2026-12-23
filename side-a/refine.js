// Contextual prompts are kept in memory, separate from the record finder.
// Never attach a collector's notes, photos, prices or shelf to a question.
(() => {
  const visited=new Set();
  let previous="",short=false, current=null;
  function afterRender(){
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
    if(!current||current.context!==context||current.user!==state.username){
      const known=(Array.isArray(t?.people)?t.people:[]).slice(0,12).map(p=>[p.name,p.role].join(" — ")).join("; ");
      current={context,known,user:state.username,prompt:t?"Identify the musicians credited on this song. Separate album credits from song credits.":"What label or runout details should I check to narrow down the year of this copy?",open:false};
    }
    const q=current;
    return '<details class="eg-more eg-question" id="eg-question" '+(q.open?'open':'')+'><summary>'+question+'</summary>'+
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
    const text=[q.context,q.known&&"Catalog credits for this track · "+q.known,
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
