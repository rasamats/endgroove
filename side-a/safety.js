// Public posts, private controls. A block filters your own view of the community.
// Visibility still depends on your profile setting and any posts you explicitly share.
(() => {
  "use strict";
  const h = escapeHtml;
  const user = name => String(name || "").trim().replace(/^@/,"").toLowerCase();
  const me = () => user(state.username);
  const scope = () => "eg.community.v1:" + (me() || "@guest") + ":" + (state.authUser?.id || "");
  const signedIn = () => !!(me() && state.authToken && !state.authToken.startsWith("local_") && canCallCloudApi());
  let saved, modal, revision=0;
  function record() {
    if (saved?.key === scope()) return saved;
    let data;
    try { data=JSON.parse(localStorage.getItem(scope()) || "{}"); } catch {}
    return saved={key:scope(),read:Number(data?.read) || 0,
      hidden:new Set(Array.isArray(data?.hidden)?data.hidden:[]),
      pending:new Map(Object.entries(data?.pending || {}))};
  }
  function store(r) {
    try {
      localStorage.setItem(r.key,JSON.stringify({read:r.read,hidden:[...r.hidden],pending:Object.fromEntries(r.pending)}));
      return true;
    } catch { return false; }
  }
  function blocked(name) {return record().hidden.has(user(name));}
  function unread(post) {return Number(post.createdAt)>record().read;}
  function markRead() {
    const r=record();
    r.read=Date.now();
    const ok=store(r);
    render();
    showToast(ok?"Marked as read on this device":"Marked as read for this session");
  }
  function visibleTransfer(tr) {
    if (!tr) return false;
    // Keep previously accepted transfers reachable to complete reconciliation.
    return tr.status !== "pending" || tr.initiator===me() || !blocked(tr.initiator);
  }
  async function request(action,details={}) {
    if (!signedIn()) throw Error("Sign in to continue.");
    const username=me(), res=await fetch("/.netlify/functions/social",{
      method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+state.authToken},
      body:JSON.stringify({action,username,...details})
    });
    const data=await res.json();
    if (!res.ok || !data.ok || username!==me()) throw Error("Couldn’t confirm this request.");
    return data;
  }
  // Reconcile local-only changes first. Stale account responses may not reset a newer choice.
  async function sync(r) {
    if (!signedIn() || r.busy) return;
    r.busy=true;
    const before=[...r.hidden].join(",");
    let failed=false;
    try {
      const remote=new Set((await request("getblockedusers")).blockedUsers);
      for (const [targetUsername,on] of [...r.pending]) {
        if (r!==record()) return;
        if (remote.has(targetUsername)!==on) await request(on?"blockuser":"unblockuser",{targetUsername});
        if (on) remote.add(targetUsername); else remote.delete(targetUsername);
        if (r.pending.get(targetUsername)===on) r.pending.delete(targetUsername);
      }
      if (r!==record()) return;
      r.hidden=remote;
      for (const [name,on] of r.pending) { if (on) r.hidden.add(name); else r.hidden.delete(name); }
      store(r);
      if (before!==[...r.hidden].join(",")) {
        if (blocked(state.viewingPublicProfile?.username)) state.viewingPublicProfile=null;
        render();
      }
    } catch { failed=true; }
    finally {
      r.busy=false;
      if (!failed && r.pending.size && r===record()) sync(r);
    }
  }
  function afterRender() {
    const r=record();
    if (modal?.open && modal.dataset.scope!==r.key) modal.close();
    if (!signedIn()) { r.last=0; return; }
    if (!r.last || Date.now()-r.last>300000) {
      r.last=Date.now();
      sync(r);
    }
  }
  const btn=(action,label,name="",id="")=>`<button type="button" data-eg-safe="${action}" data-eg-user="${h(name)}" data-eg-msg="${h(id)}">${h(label)}</button>`;
  function bar(settings=false) {
    return `<div class="eg-safety">
      ${btn("preview","View as visitor")}${btn("network","Connections")}
      ${settings && state.profilePublic && me() ? `<label><input type="checkbox" data-eg-questions ${state.allowQuestionsFor===me()?"checked":""}> Allow questions about my pressings in the owners list</label>` : ""}
      ${settings?'<details><summary>Account deletion</summary><p>Use your registered email to request deletion of your account and cloud data. The team will verify your request.</p><a href="mailto:emil.rasamat@gmail.com?subject=Endgroove%20Account%20Deletion%20Request">Request account deletion ↗</a></details>':""}
    </div>`;
  }
  function actions(name,postId="") {
    if (!name || user(name)===me()) return "";
    return `<div class="eg-safety eg-report">${btn("options","Report or block",user(name),postId)}</div>`;
  }
  function panel(title,content) {
    if (!modal) {
      modal=document.createElement("dialog");
      modal.id="eg-safety";
      modal.setAttribute("aria-labelledby","eg-safety-title");
      modal.addEventListener("close",()=>{++revision;modal.replaceChildren();});
      document.body.append(modal);
    }
    modal.dataset.scope=scope();
    modal.innerHTML=`<header><h2 id="eg-safety-title">${h(title)}</h2>${btn("close","Close")}</header><div class="eg-body">${content}</div>`;
    if (!modal.open) modal.showModal();
    return ++revision;
  }
  function network(){
    const r=record(), following=state.following.filter(handle=>!blocked(handle));
    const row=(handle,action,name)=>`<div class="eg-row"><span>@${h(handle)}</span>${btn(action,name,handle)}</div>`;
    panel("Connections",`<p>Blocking hides a collector in your feed, searches, owners and incoming requests. They can still see public records and posts. Switch off Public Profile to hide your shelf from visitors.</p>
      <h3>Blocked</h3>${[...r.hidden].map(name=>row(name,"unblock","Unblock")).join("") || "<p>No blocked collectors.</p>"}
      <p>${r.pending.size ? "Some changes are saved only on this device." : ""}</p>
      ${r.pending.size && signedIn() ? btn("sync","Retry sync") : ""}
      <h3>People you follow</h3>${following.map(name=>row(name,"unfollow","Unfollow")).join("") || "<p>Follow someone to see their shared spins here.</p>"}
      <h3>Public followers</h3><div id="eg-followers"></div>${signedIn()?btn("followers","Show followers"):"<p>Sign in to see public followers.</p>"}`);
  }
  async function followers(button) {
    const ticket=revision;
    button.disabled=true;
    try {
      const result=await request("followers",{cursor:button.dataset.next || ""});
      if (!modal.open || revision!==ticket) return;
      const host=modal.querySelector("#eg-followers");
      result.followers.filter(name=>!blocked(name)).forEach(name=>{
        const row=document.createElement("div");
        row.className="eg-row";
        row.innerHTML=`<span>@${h(name)}</span>${btn("options","Report or block",name)}`;
        host.append(row);
      });
      button.dataset.next=result.nextCursor;
      button.textContent="Check next page";
      button.hidden=!result.nextCursor;
      if (!result.nextCursor && !host.children.length) host.textContent="No public followers yet.";
    } catch {button.textContent="Couldn’t load. Try again";}
    finally {button.disabled=false;}
  }
  async function preview() {
    const name=me(), title="What visitors see";
    if (!name || !canCallCloudApi()) return panel(title,"<p>Connect to Endgroove and sign in to check the public profile.</p>");
    const ticket=panel(title,"<p role='status'>Checking the public link…</p>");
    const note="<p>Your public posts, shared spins and links stay separate from your shelf setting.</p>";
    try {
      const res=await fetch("/.netlify/functions/social?action=profile&user="+encodeURIComponent(name),{cache:"no-store",credentials:"omit"});
      const data=await res.json();
      if (ticket!==revision || name!==me() || !modal.open) return;
      if (res.status===403 && data.isPrivate) return panel(title,"<h3>Private profile</h3><p>Your shelf is hidden in Friends.</p>"+note);
      const p=data.profile;
      if (!res.ok || !p?.profilePublic || p.username!==name) throw Error();
      const crates=new Map(p.crates.map(c=>[c.id,c.name]));
      panel(title,`<h3>${h(p.nickname)} · @${h(name)}</h3>
        <p>${p.crateIds.length} records · ${p.crates.length} crates</p>
        ${!state.profilePublic?"<p><strong>The public link is still visible.</strong> Check your connection and retry saving your profile.</p>":""}
        ${note}<p>Visitors can see these records, crates and ratings. Paid prices, loans, private notes and wantlist limits stay off this profile.</p>
        <p>${h([...crates.values()].join(" · "))}</p>${p.crateIds.map(id=>{
          const a=p.importedAlbums[id] || ALBUMS[id], rating=p.albumRatings[id];
          return `<div class="eg-row"><span>${h(a ? a.artist+" · "+a.title : id)}</span><small>${h([crates.get(p.albumCrateMap[id]),rating && rating+"/5"].filter(Boolean).join(" · "))}</small></div>`;
        }).join("")}`);
    } catch {
      if (ticket===revision && modal.open) panel(title,"<p>Couldn’t check the live profile. Please reconnect and try again.</p>");
    }
  }
  function options(name,id) {
    panel("@"+name,`<p>Hide their posts, profile, incoming requests and album matches in your view. Public content stays visible to others.</p>
      ${btn("block","Block in Friends",name)}
      <h3>${id?"Report this post":"Report this collector"}</h3>
      ${signedIn()?`<label>What happened?<textarea maxlength="500" rows="4"></textarea></label>
      <p>Reports include your handle and go to the Endgroove moderation queue.</p>${btn("report","Submit report",name,id)}
      <p role="status"></p>`:"<p>Sign in to send a report.</p>"}`);
  }
  async function report(button,name,id) {
    const details=modal.querySelector("textarea").value.trim(), status=modal.querySelector("[role=status]");
    if (!details) {status.textContent="Tell us what happened.";return;}
    const ticket=revision;
    button.disabled=true;
    try {
      const response=await request("reportcontent",{targetUsername:name,postId:id,details});
      if (!response.reportId) throw Error();
      if (modal.open && ticket===revision) panel("Report submitted",`<p>Reference ${h(response.reportId)}. Your report is in the moderation queue.</p>`);
    } catch {status.textContent="Couldn’t confirm submission. Check your sign-in and connection.";button.disabled=false;}
  }
  document.addEventListener("change",event=>{
    if (!event.target.matches?.("[data-eg-questions]") || !me() || !state.profilePublic) return;
    state.allowQuestionsFor=event.target.checked ? me() : "";
    persistCrate();
  });
  document.addEventListener("click",async event=>{
    const b=event.target.closest?.("[data-eg-safe]");
    if (!b) return;
    const action=b.dataset.egSafe,name=user(b.dataset.egUser),id=b.dataset.egMsg;
    const r=record();
    if (action==="close") modal.close();
    if (action==="network") network();
    if (action==="preview") preview();
    if (action==="followers") followers(b);
    if (action==="sync") {
      const ticket=revision;
      b.disabled=true;
      await sync(r);
      if (ticket===revision && modal.open) network();
    }
    if (!name || name===me()) return;
    if (action==="options") options(name,id);
    if (action==="report") report(b,name,id);
    if (action==="unfollow" && state.following.includes(name)) { toggleFollowUser(name); network(); }
    if (action==="block" || action==="unblock") {
      const on=action==="block";
      if (on) r.hidden.add(name); else r.hidden.delete(name);
      r.pending.set(name,on);
      const ok=store(r);
      if (on && user(state.viewingPublicProfile?.username)===name) state.viewingPublicProfile=null;
      if (on) modal.close(); else network();
      render();
      showToast(!ok?"Changed for this session. Device storage full.":on?"Blocked in Friends":"Unblocked");
      sync(r);
    }
  });
  window.egSafety={blocked,afterRender,bar,markRead,actions,unread,visibleTransfer};
  afterRender();
})();
