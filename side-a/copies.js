// Album metadata can go to a public profile. Keep a copy's purchase, photos,
// loan, remote instance and sync state entirely outside that object.
(() => {
  "use strict";
  let cache, undo, purchase, dialog;
  const h = v => escapeHtml(v);
  const scope = () => "eg.copies.v1/" + shelfStorageKey(state.username);
  const remote = () => String(state.discogsUsername || "").toLowerCase();
  const release = id => discogsReleaseNumber(ALBUMS[id]?.discogs?.releaseId);
  const loanDue = c => c.loan && c.due && c.due <= today();
  const today = () => new Date().toLocaleDateString("sv-SE");
  const busy = new Set();
  const gradeCodes = { mint:"M", nearMint:"NM", vgPlus:"VG+", vg:"VG" };
  const ready = id => !!release(id) && !ALBUMS[id]?.pressingUnconfirmed;
  function book() {
    const key = scope();
    if (cache?.key === key) return cache;
    let saved;
    try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
    return cache = {key, cards: Object.assign(Object.create(null), saved?.cards),
      policy: Object.assign(Object.create(null), saved?.policy)};
  }
  function write() {
    try {
      const {key, cards, policy} = book();
      localStorage.setItem(key, JSON.stringify({cards,policy}));
      return true;
    } catch {
      cache = null;
      showToast("Couldn’t save private copy details. Free device space and try again.");
      return false;
    }
  }
  function copies(id) {
    const stored = book().cards[id];
    if (stored?.length) return stored;
    const first = {};
    if (state.discogsCollectionIds.includes(id) && state.discogsInstanceMap[id]) {
      first.instance = String(state.discogsInstanceMap[id]);
      first.owner = remote();
      first.release = release(id);
    }
    return [first];
  }
  function linked(c, id) {
    return c.instance && c.owner === remote() && c.release === release(id);
  }
  function status(c, id) {
    if (linked(c,id)) return "Synced";
    if (c.instance) return "Check account";
    if (!ready(id)) return "Check pressing";
    if (c.status === "Pending" && !busy.has(scope()+"/"+release(id))) return "Check retry";
    return c.status || "On this device";
  }
  function updateLink(id) {
    const card = copies(id).find(c => linked(c,id));
    if (card) {
      state.discogsInstanceMap[id] = card.instance;
      if (!state.discogsCollectionIds.includes(id)) state.discogsCollectionIds.unshift(id);
    } else {
      delete state.discogsInstanceMap[id];
      state.discogsCollectionIds = state.discogsCollectionIds.filter(i=>i !== id);
    }
    saveDiscogsAuthLocal();
  }
  function unlinked(id) {
    const list = copies(id);
    list.forEach(c => {
      delete c.instance; delete c.release; delete c.owner; delete c.status; delete c.error;
    });
    book().cards[id] = list;
    updateLink(id);
    write();
  }
  function corrected(id) {
    if (!state.crateIds.includes(id)) return;
    unlinked(id);
    for (const c of copies(id)) c.status = "Needs review";
    write();
  }
  function reviewEdition(album) {
    if (window.egEditions) window.egEditions.show(album);
    else showToast("Confirm this pressing before syncing.");
  }
  function canCorrect(id) {
    if (busy.has(scope()+"/"+release(id))) { showToast("Wait for Discogs to finish syncing this copy."); return false; }
    if (copies(id).length === 1) return true;
    open(id,0,"Choose the copy to separate first. You can then transfer or correct that copy.");
    return false;
  }
  function mayUnlink(id) {
    if (!canCorrect(id)) return false;
    const c = copies(id)[0];
    if (c.folder && Number(c.folder)!==1) {
      showToast("Manage this copy in Discogs folder "+c.folder+".");
      return false;
    }
    if (c.instance && !linked(c,id)) { showToast("Review the connected Discogs account first."); return false; }
    return confirm("Remove this copy from @"+state.discogsUsername+" on Discogs? The local record stays on your shelf.");
  }
  function saveLink(id,c,d) {
    c.instance = String(d.instanceId);
    c.owner = remote();
    c.release = release(id);
    c.folder = d.folderId || 1;
    delete c.status; delete c.error;
    updateLink(id);
  }

  // Separate UI confirmation for a second copy. Even on a lost response, a
  // retry checks Discogs against the original list of linked instances first.
  async function sync(id, c) {
    if (!isDiscogsConnected() || !state.crateIds.includes(id) || !ready(id) || c.instance) return;
    const b = book(), rid = release(id), name = remote(), lock = scope()+"/"+rid;
    if (busy.has(lock)) {
      if (!c.uncertain) {
        c.status = "Needs review"; c.error = "Another copy is syncing. Open this card to sync afterward.";
        write();
      }
      return;
    }
    const known = new Set();
    let firstUnlinked;
    // A correction can split one pressing across local album keys. Resolve
    // those keys in shelf order and never count a tentative scan as a copy.
    for (const aid of state.crateIds) {
      if (!ready(aid) || release(aid) !== rid) continue;
      for (const other of copies(aid)) {
        if (linked(other,aid)) known.add(other.instance);
        else if (!other.instance) firstUnlinked ||= other;
      }
    }
    if (firstUnlinked !== c) {
      c.status = "Needs review"; c.error = "Link earlier copies first or refresh the Discogs import.";
      write(); return;
    }
    const valid = () => b === book() && name === remote() && isDiscogsConnected() &&
      state.crateIds.includes(id) && b.cards[id]?.includes(c) && rid === release(id);
    const checkOnly = !!c.uncertain;
    busy.add(lock);
    c.status = "Pending"; c.uncertain = true; delete c.error;
    if (!write()) { busy.delete(lock); return; }
    try {
      const res = await callDiscogsApi({
        action:"copy-add", ...getDiscogsAuthPayload(), username: state.discogsUsername,
        releaseId:rid, known:[...known], checkOnly
      });
      if (!valid()) return;
      if (res?.missing && checkOnly) {
        c.status = "Needs review";
        c.error = "Discogs has no matching new copy. Tap Sync copy to submit again.";
        delete c.uncertain;
      } else {
        if (!res?.ok || !res.instanceId) throw Error("Couldn’t verify the Discogs copy.");
        saveLink(id,c,res);
        delete c.uncertain;
        persistCrate();
      }
    } catch (e) {
      if (!valid()) return;
      c.status = "Needs review";
      c.error = [401,403].includes(e.status) ? "Reconnect Discogs in Settings, then check again."
        : String(e.message || "Connection interrupted. Check Discogs before retrying.").slice(0,180);
    } finally {
      busy.delete(lock);
      if (valid()) {
        write();
        if (dialog?.open && dialog.dataset.syncing === id) open(id, b.cards[id].indexOf(c));
        render();
      }
    }
  }
  function policy() {
    if (!isDiscogsConnected()) return false;
    const b = book(), user = remote();
    if (typeof b.policy[user] !== "boolean") {
      b.policy[user] = confirm("Automatically add confirmed pressings to @"+state.discogsUsername+
        " on Discogs when you use Add to Shelf or Bought? Cancel to keep additions local. Change this in Settings.");
      if (!write()) return false;
    }
    return b.policy[user];
  }
  function added(id) {
    const details = purchase?.id === id ? purchase.details : {};
    const b = book(), list = b.cards[id] = copies(id);
    Object.assign(list[0], details);
    if (!write()) {
      if (purchase?.id === id) purchase.unsaved = true;
      return;
    }
    if (ready(id) && !list[0].instance && policy()) void sync(id, list[0]);
  }
  function extra(id,details = {}) {
    const b = book(), list = copies(id);
    if (!confirm("Add another physical copy of this pressing? This keeps both copies on your shelf.")) return false;
    b.cards[id] = [...list, details];
    if (!write()) return false;
    if (ready(id) && policy()) void sync(id, details);
    render();
    return true;
  }
  function bought(album,paid = "",grade = "") {
    const details = {paid:String(paid ?? ""), date:today(), vinyl:gradeCodes[grade] || ""};
    let id = album.id;
    if (!state.crateIds.includes(id)) {
      const {release:rid} = shelfIdentity(album);
      const existing = rid && !album.pressingUnconfirmed && state.crateIds.find(aid => ready(aid) && release(aid) === rid);
      if (existing) id = existing;
    }
    if (state.crateIds.includes(id)) return extra(id,details);
    if (!ALBUMS[id]) ALBUMS[id] = album;
    purchase = {id, details};
    try {
      toggleCrate(id);
      if (purchase.unsaved) {
        showToast("Shelf entry added. Free storage to save the price and grade in My copy.");
        return false;
      }
    } finally { purchase = null; }
    return state.crateIds.includes(id);
  }

  function remember(ids) {
    const set = new Set(ids);
    undo = {key:scope(), rows:state.crateIds.flatMap((id,index)=>set.has(id)
      ? [{id,index,crate:state.albumCrateMap[id],cards:book().cards[id]}] : [])};
    for (const id of ids) delete book().cards[id];
    write();
    showUndo();
  }
  function showUndo() {
    document.getElementById("eg-copies-undo")?.remove();
    const node = document.createElement("button"), myKey = scope();
    node.id="eg-copies-undo";
    node.textContent="Undo removal";
    node.onclick=()=>{ if (myKey === scope()) restoreUndo(); node.remove(); };
    document.body.append(node);
    setTimeout(()=>node.remove(),7500);
  }
  function restoreUndo() {
    if (!undo || undo.key !== scope()) return;
    for (const {id,index,crate,cards,removed} of undo.rows) {
      if (!ALBUMS[id] || (state.crateIds.includes(id) && !undo.one)) continue;
      if (!state.crateIds.includes(id)) state.crateIds.splice(index,0,id);
      if (crate && getCrateById(crate)) state.albumCrateMap[id] = crate;
      if (removed) {
        // Preserve edits or purchases made after the removal.
        const current = [...copies(id)];
        if (!removed.instance || !current.some(c=>c.instance === removed.instance && c.owner === removed.owner)) {
          current.splice(Math.max(0,cards.indexOf(removed)),0,removed);
        }
        book().cards[id]=current;
      } else if (cards) book().cards[id] = cards;
      if (undo.one) updateLink(id);
    }
    undo=null;
    write(); persistCrate(); render(); showToast("Restored to My Shelf");
  }
  function canRemove(ids) {
    if (ids.some(id => busy.has(scope()+"/"+release(id)))) {showToast("Wait for this copy to finish syncing."); return false;}
    return !ids.some(id=>copies(id).length > 1 || copies(id).some(c=>c.loan)) ||
      confirm("Remove all selected copies, including loans? To remove one, use its copy card. Discogs stays unchanged.");
  }
  function button(id) {
    const list = copies(id), text = list.length === 1 ? "My copy" : list.length+" copies";
    const badge = list.some(loanDue) ? "Loan due" : list.some(c=>c.loan) ? "On loan"
      : list.some(c=>c.uncertain || c.status) ? status(list.find(c=>c.uncertain || c.status),id)
      : !ready(id) ? "Check pressing" : "";
    return '<button type="button" class="eg-copy-button" data-eg-copy="'+h(id)+'">'+text+(badge ? ' · '+h(badge) : '')+'</button>';
  }
  function list(albums) {
    const groups = new Map(), masters = new Map();
    for (const a of albums) {
      const {master,name} = shelfIdentity(a);
      if(name && master) masters.set(name, !masters.has(name) || masters.get(name) === master ? master : null);
    }
    for (const a of albums) {
      const identity=shelfIdentity(a);
      const name=identity.name, master=identity.master || masters.get(name);
      const key = master ? "m"+master : name ? "n"+name : "i"+a.id;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(a);
    }
    return [...groups.values()].map(([a,...others]) => {
      const first = renderShelfAlbumCard(a);
      if (!others.length) return first;
      const total = [a,...others].reduce((n,r)=>n+copies(r.id).length,0);
      return '<div class="eg-edition-group">'+first+'<details '+(others.some(r=>state.selectedCrateIds.includes(r.id))?'open':'')+
        '><summary>'+total+' copies · Show '+others.length+' more on this shelf</summary>'+others.map(renderShelfAlbumCard).join("")+'</details></div>';
    }).join("");
  }
  function popup(title, content) {
    dialog?.close();
    const d = document.createElement("dialog");
    const key = scope();
    d.className = "eg-copy-panel";
    d.setAttribute("aria-label", title);
    d.innerHTML = '<div class="eg-copy-top"><h2>'+h(title)+'</h2><button type="button" aria-label="Close">×</button></div>'+content;
    d.querySelector("button").onclick = () => d.close();
    d.onclose=()=>d.remove();
    d.addEventListener("click",e=>{
      if (key !== scope()) { e.stopImmediatePropagation(); e.preventDefault(); d.close(); }
    },true);
    document.body.append(d);
    d.showModal();
    dialog = d;
    return d;
  }
  async function photo(file) {
    if (!file) return "";
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type) || file.size>16000000) throw Error("Choose a JPEG, PNG or WebP up to 16 MB.");
    const source = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 520 / Math.max(source.width,source.height));
    canvas.width = source.width * scale;
    canvas.height = source.height * scale;
    canvas.getContext("2d").drawImage(source,0,0,canvas.width,canvas.height);
    source.close();
    return canvas.toDataURL("image/jpeg",.70);
  }
  function split(id,index) {
    const b = book(), rows = copies(id);
    if (rows.length < 2 || busy.has(scope()+"/"+release(id))) return;
    const newId = "copy-"+crypto.randomUUID();
    const newAlbum = {...ALBUMS[id], id:newId, discogs:{...ALBUMS[id].discogs}, pressing:{...ALBUMS[id].pressing}};
    b.cards[id] = rows.filter((_,i)=>i!==index);
    b.cards[newId] = [rows[index]];
    if (!write()) return;
    state.importedAlbums[newId] = ALBUMS[newId] = newAlbum;
    state.crateIds.unshift(newId);
    if (state.albumRatings[id]) state.albumRatings[newId] = state.albumRatings[id];
    if (state.albumCrateMap[id]) state.albumCrateMap[newId] = state.albumCrateMap[id];
    updateLink(id); updateLink(newId);
    persistCrate(); render();
    return newAlbum;
  }
  function photos(card) {
    const saved=Array.isArray(card.photos)?card.photos:[card.photo];
    return saved.filter(v=>typeof v==="string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v)).slice(0,4);
  }
  function open(id,index=0, notice="") {
    const b = book(), a = ALBUMS[id];
    if (!a || !state.crateIds.includes(id)) return;
    const rows = b.cards[id] = copies(id);
    const c = rows[index];
    if (!c) return;
    const disable = busy.has(scope()+"/"+release(id)) ? "disabled" : "";
    const field = (key, caption, type="text", attr="") => `<label>${caption}<input type="${type}" name="${key}" maxlength="140" value="${h(c[key])}" ${attr}></label>`;
    const select = (key,caption)=>`<label>${caption}<select name="${key}">${["","M","NM","VG+","VG","G+","G","F","P"].map(g=>`<option value="${g}" ${c[key]===g?"selected":""}>${g || "Ungraded"}</option>`).join("")}</select></label>`;
    const d=popup(a.title,`
      <p class="eg-copy-meta">${h([a.artist,a.year,a.catalogNo].filter(Boolean).join(" · "))}</p>
      <p>Private on this device. Save a backup in Settings before switching devices.</p>
      ${notice?`<strong>${h(notice)}</strong>`:""}
      <div class="eg-copy-tabs">${rows.map((copy,n)=>`<button type="button" data-index="${n}" aria-pressed="${index===n}">Copy ${n+1}${copy.loan?" · Lent":""}</button>`).join("")}
      <button type="button" data-extra ${disable}>+ Another copy</button></div>
      <div class="eg-copy-sync"><p>${h(status(c,id))}${c.instance?" · Discogs #"+h(c.instance):""}${c.error?" · "+h(c.error):""}</p>
      ${!ready(id)?'<button type="button" data-check>Identify edition</button>':
        !c.instance && isDiscogsConnected()?`<button type="button" ${disable} data-sync>${c.uncertain?"Check Discogs":"Sync copy"}</button>`:
        !isDiscogsConnected()?'<button type="button" data-connect>Connect Discogs</button>':""}</div>
      <form>
        <div class="eg-copy-grid">
          ${select("vinyl","Record")}${select("sleeve","Sleeve")}
          ${field("paid","Paid · USD","number",'step=".01" min="0"')}${field("date","Acquired","date")}
          ${field("shop","Shop or seller")}${field("defects","Defects")}
        </div>
        <label>My notes<textarea name="note" rows="2" maxlength="1600">${h(c.note)}</textarea></label>
        <div class="eg-copy-gallery">${photos(c).map((img,i)=>`<label><img src="${img}" alt="Copy photo ${i+1}"><input type="checkbox" name="erase" value="${i}"> Remove photo ${i+1}</label>`).join("")}</div>
        <label>Add photos · Up to four per copy<input type="file" multiple name="image" accept="image/jpeg,image/png,image/webp"></label>
        <details ${c.loan?"open":""}><summary>${c.loan?"Lent to "+h(c.loan):"Lend this copy"}</summary>
          ${field("loan","Borrower")}<div class="eg-copy-grid">${field("since","Out since","date")}${field("due","Remind me on My Shelf","date")}</div>
          ${c.loan?'<button type="button" data-return>Mark returned</button>':""}
        </details>
        <p role="alert"></p>
        <div class="eg-copy-tabs"><button class="eg-copy-save" type="submit">Save copy</button>
        ${rows.length>1?`<button type="button" data-split ${disable}>Separate copy</button><button type="button" data-remove ${disable}>Remove copy</button>`:""}</div>
      </form>`);
    const form=d.querySelector("form");
    const err = msg=>{d.querySelector("[role=alert]").textContent = msg;};
    let dirty = false;
    const changed = () => !dirty || confirm("Leave without saving your changes?");
    form.oninput=()=>dirty=true;
    d.querySelector(".eg-copy-top button").onclick=()=>{if(changed())d.close();};
    d.oncancel=e=>{if(!changed())e.preventDefault();};
    const click=(selector,fn)=>{
      const el=d.querySelector(selector);
      if (el) el.onclick=()=>{if (b===book() && b.cards[id]===rows && changed())fn();};
    };
    d.querySelectorAll("[data-index]").forEach(btn=>btn.onclick=()=>{if(changed())open(id,Number(btn.dataset.index));});
    click("[data-extra]",()=>{if(extra(id))open(id,rows.length);});
    click("[data-connect]",()=>{d.close(); state.activeTab="settings"; render();});
    click("[data-check]",()=>{d.close(); reviewEdition(a);});
    click("[data-sync]",async()=>{
      d.dataset.syncing=id;
      d.querySelector("[data-sync]").disabled=true;
      form.inert=true;
      await sync(id,c);
      if (d.open) open(id,index);
    });
    click("[data-return]",()=>{
      delete c.loan; delete c.since; delete c.due;
      if(write()){ open(id,index,"Returned to My Shelf.");render(); }
    });
    click("[data-split]",()=>{
      const album=split(id,index);
      if (!album) return;
      d.close(); openAlbumStory(album.id); reviewEdition(album);
    });
    click("[data-remove]",()=>{
      if (!confirm("Remove only copy "+(index+1)+" from My Shelf? This leaves Discogs unchanged.")) return;
      undo={key:scope(), one:true, rows:[{id,index:state.crateIds.indexOf(id),cards:rows,removed:c}]};
      b.cards[id]=rows.filter(other=>other!==c);
      if (!write()) return;
      updateLink(id); persistCrate(); d.close(); render(); showUndo();
    });
    form.onsubmit=async e=>{
      e.preventDefault();
      const fields = new FormData(form);
      try {
        const retained = photos(c).filter((_,i)=>!fields.getAll("erase").includes(String(i)));
        const files = fields.getAll("image").filter(file=>file.size);
        if (files.length+retained.length>4) return err("Keep up to four photos per copy.");
        for (const file of files) retained.push(await photo(file));
        if (b !== book() || b.cards[id] !== rows || !d.open) return err("This copy changed. Reopen its card.");
        const patch = {photos:retained, photo:undefined};
        for (const name of ["vinyl","sleeve","paid","date","shop","defects","note","loan","since","due"]) patch[name]=String(fields.get(name)||"").trim();
        if (!patch.loan) patch.due=patch.since="";
        else if (!patch.since) patch.since=today();
        if (patch.due && patch.since>patch.due) return err("The reminder must be on or after the loan date.");
        Object.assign(c,patch);
        if (!write()) return err("Storage full. Please free up space and try again.");
        d.close();render();showToast("Private copy saved");
      } catch (e) { err(e.message || "Photo couldn’t be saved."); }
    };
  }
  // Keep pre-import snapshots and partial imports out of the shelf quota.
  let db;
  function vault(key,value) {
    db ||= new Promise((resolve,reject)=>{
      const req = indexedDB.open("eg-copy-snapshots",1);
      req.onupgradeneeded=()=>req.result.createObjectStore("payload");
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    return db.then(database=>new Promise((resolve,reject)=>{
      const tx=database.transaction("payload",value===undefined?"readonly":"readwrite");
      const store=tx.objectStore("payload");
      const req=value===undefined?store.get(key):value===null?store.delete(key):store.put(value,key);
      tx.oncomplete=()=>resolve(req.result);
      tx.onabort=()=>reject(tx.error);
    }));
  }
  function keys() {
    return {
      shopping:shopping().key,
      songs:"eg.songs.v1/"+shelfStorageKey(state.username),
      later:"eg.later.v1/"+shelfStorageKey(state.username),
      scans:shopping().key+"/queued",
      sessions:"eg.studio.v1."+(state.username==="guest"?"@guest":state.username||"guest"),
      review:window.egEditions?.storageKey() || "eg.edition-review.v1:"+(state.username === "local" ? "@local" : state.username || "local")
    };
  }
  function archive() {
    const items={};
    for (const id of state.crateIds) if (ALBUMS[id]) items[id]=ALBUMS[id];
    const data=Object.fromEntries(Object.entries(keys()).map(([k,v])=>[k,JSON.parse(localStorage.getItem(v)||"null")]));
    // Never serialize state, OAuth tokens or library policy preferences.
    return {format:"Endgroove / 1",date:new Date().toISOString(),items,ids:state.crateIds,crates:state.crates,
      map:state.albumCrateMap,ratings:state.albumRatings,cards:book().cards, data};
  }
  async function checkpoint() {
    const key=scope();
    try { await vault(key+"/before",archive()); }
    catch { throw Error("Couldn’t save a recovery snapshot. Free space in this browser before importing."); }
    if (key!==scope()) throw Error("Account changed. Start again.");
  }
  const safeId=id=>typeof id==="string" && /^[\w.-]{1,200}$/.test(id) && !(id in Object.prototype);
  function fromFile(json) {
    // Disallow markup in restored data flowing into the legacy record templates.
    return JSON.parse(json,(k,v)=>{
      if (["__proto__","constructor","prototype"].includes(k)) throw Error("Invalid backup key.");
      if (typeof v==="string" && /^(?:javascript|vbscript|data:text):/i.test(v.replace(/\s/g,""))) throw Error("Invalid backup link.");
      if (typeof v==="string" && /url$|cover$/i.test(k) && /["'<>]/.test(v)) return "";
      return typeof v==="string" ? v.replace(/</g,"‹").replace(/>/g,"›") : v;
    });
  }
  async function restore(raw) {
    const key=scope();
    const obj = raw || await vault(key+"/before");
    if (!obj) throw Error("No import snapshot yet on this device.");
    if (obj.format!=="Endgroove / 1" || !Array.isArray(obj.ids) || !Array.isArray(obj.crates) ||
        obj.ids.some(id=>!safeId(id) || obj.items?.[id]?.id !== id || !obj.items[id].title) ||
        obj.crates.some(c=>!safeId(c?.id)) ||
        Object.values(obj.cards||{}).some(v=>!Array.isArray(v) || v.some(c=>!c || typeof c!=="object"))) throw Error("Choose an Endgroove backup.");
    if (busy.size || state.discogsImportBusy) throw Error("Finish the current sync or import before restoring.");
    if (key!==scope() || !confirm("Replace this shelf with "+obj.ids.length+" entries saved "+String(obj.date).slice(0,10)+
        "? Restoring also replaces local wants, photos, copy notes and listening data. Private wantlist sync will pause until you choose to reconnect. Your normal shelf visibility applies. Discogs stays unchanged.")) return;
    const entries=Object.entries(keys()).map(([k,v])=>[v,obj.data?.[k] || null]);
    entries.push([key,{cards:obj.cards||{}, policy:book().policy}]);
    const previous=entries.map(([k])=>[k,localStorage.getItem(k)]);
    const normalized=obj.ids.map(id=>normalizeAlbum(obj.items[id]));
    if (raw) await checkpoint();
    if (key!==scope()) return;
    try {
      entries.forEach(([k,v])=>v===null?localStorage.removeItem(k):localStorage.setItem(k,JSON.stringify(v)));
    } catch (e) {
      previous.forEach(([k,v])=>v===null?localStorage.removeItem(k):localStorage.setItem(k,v));
      throw Error("Too little storage to restore the private data.");
    }
    window.egStore?.pauseForRecovery();
    cache=undefined; undo=null; shoppingData=undefined;
    state.selectedCrateIds=[]; state.activeCrateFilter="all";
    state.crateIds=obj.ids;
    state.crates=obj.crates;
    state.albumCrateMap=obj.map || {}; state.albumRatings=obj.ratings || {};
    state.importedAlbums={}; state.discogsCollectionIds=[]; state.discogsInstanceMap={};
    for (const album of normalized) {
      state.importedAlbums[album.id]=ALBUMS[album.id]=album;
      const c=copies(album.id).find(c=>linked(c,album.id));
      if(c){state.discogsCollectionIds.push(album.id);state.discogsInstanceMap[album.id]=c.instance;}
    }
    saveDiscogsAuthLocal();
    persistCrate(); render();
    showToast("Backup restored. Reload to refresh session notes.");
  }
  function download() {
    const el=document.createElement("a");
    el.download="Endgroove-private-"+today()+".json";
    el.href=URL.createObjectURL(new Blob([JSON.stringify(archive())],{type:"application/json"}));
    el.click(); setTimeout(()=>URL.revokeObjectURL(el.href),30000);
  }

  function summarize(pages) {
    let missing=0, extra=0, folders=new Set(), seen=new Set(), copies=0;
    for (const page of pages) for (const row of page.releases) {
      const id=discogsReleaseNumber(row?.basic_information?.id || row?.id);
      if (!id || !row?.basic_information?.title) { missing++; continue; }
      copies++;
      if (seen.has(id)) extra++;
      seen.add(id);
      if (row.folder_id) folders.add(row.folder_id);
    }
    return {missing,extra,folders:[...folders],distinct:seen.size,copies};
  }
  function preview(user,pages,wantCount) {
    const {missing,extra,folders,distinct,copies}=summarize(pages);
    const skipped = pages.flatMap(p=>p.releases).filter(r=>!r?.basic_information?.title || !discogsReleaseNumber(r?.basic_information?.id || r?.id));
    const current = new Set(state.crateIds.map(release).filter(Boolean));
    const overlap = new Set(pages.flatMap(p=>p.releases)
      .filter(r=>r?.basic_information?.title).map(r=>discogsReleaseNumber(r.basic_information?.id||r.id)).filter(id=>current.has(id)));
    return new Promise(resolve=>{
      const d=popup("Import @"+user,`
        <p>Merge these with your shelf. Existing ratings, crates and private cards stay in place. A snapshot is saved before importing.</p>
        <dl class="eg-copy-grid">
          <div><dt>Physical copies</dt><dd>${copies}</dd></div><div><dt>Pressings</dt><dd>${distinct}</dd></div>
          <div><dt>Repeat copies</dt><dd>${extra}</dd></div><div><dt>Skipped entries</dt><dd>${missing}</dd></div>
        </dl>
        <p>${overlap.size} pressings already match by release ID. Each Discogs copy keeps its own card.</p>
        ${missing?`<details><summary>Review skipped entries</summary>${skipped.slice(0,50).map(r=>`<p>${h(r?.basic_information?.title||"No title")} · ${h(r?.basic_information?.id || r?.id || "No release ID")}</p>`).join("")}</details>`:""}
        <p>Discogs folders · ${folders.map(f=>"#"+h(f)).join(", ") || "Unavailable"}</p>
        ${state.profilePublic?'<p>New entries will appear on your public shelf.</p>':""}
        <label class="eg-check"><input type="checkbox" ${wantCount?"checked":""}>Merge wantlist ${wantCount===null?"separately":"("+wantCount+")"}</label>
        <div class="eg-copy-tabs"><button type="button" class="eg-copy-save">Import</button><button type="button" data-cancel>Cancel</button></div>`);
      d.querySelector(".eg-copy-save").onclick=()=>{resolve({wants:d.querySelector("input").checked});d.close();};
      d.querySelector("[data-cancel]").onclick=()=>d.close();
      d.addEventListener("close",()=>resolve(null));
    });
  }
  function importLinks(user) {
    const b=book(), owner=user.toLowerCase();
    const linkedIds=new Map(), touched=new Set();
    for (const id of state.crateIds) {
      for (const c of b.cards[id]||[]) if(c.owner===owner && c.instance) linkedIds.set(c.instance,id);
    }
    return {
      link(id,item) {
        const instance=String(item.instance_id);
        const prev=linkedIds.get(instance);
        const rid=discogsReleaseNumber(item.basic_information?.id||item.id);
        if(prev && release(prev)===rid) id=prev;
        const rows=b.cards[id] ||= [];
        let c=rows.find(c=>c.instance===instance && c.owner===owner);
        c ||= rows.find(c=>!c.instance);
        if(!c) rows.push(c={});
        Object.assign(c,{instance,release:rid,owner,folder:item.folder_id || 1});
        delete c.status; delete c.error; delete c.uncertain;
        touched.add(id);
        linkedIds.set(instance,id);
      },
      finish() {
        for(const id of touched){
          const c=b.cards[id].find(c=>c.owner===owner);
          if(c) state.discogsInstanceMap[id]=c.instance;
        }
        if(!write()) throw Error("Shelf loaded but copy storage is full. Free storage and repeat the import.");
        saveDiscogsAuthLocal();
      }
    };
  }
  async function prepare(user) {
    const key=scope(), name=remote(), auth=user.toLowerCase()===name ? getDiscogsAuthPayload() : {};
    const guard=()=>{if(key!==scope() || name!==remote())throw Error("Account changed. Import cancelled.");};
    const staging=key+"/import/"+user.toLowerCase();
    let saved=await vault(staging).catch(()=>null);
    guard();
    const pages=[];
    let count=1;
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    for(let page=1;page<=count;page++){
      state.discogsBusyText="Checking Discogs · "+page+" / "+count;
      render();
      let data=page>1 && page<=saved?.n ? await vault(staging+"/"+page) : null;
      for(let attempt=0;!data;attempt++){
        guard();
        try { data=await callDiscogsApi({action:"import",username:user,page,perPage:100,...auth}); }
        catch(e){
          if(attempt>=3 || (e.status && e.status!==429 && e.status<500)) throw e;
          await pause(1000*Math.min(15,Number(e.retryAfter)||2*(attempt+1)));
        }
      }
      guard();
      if(!Array.isArray(data.releases)) throw Error("Incomplete import. Try again.");
      if(page>1 && (count!==Number(data.pagination?.pages || 1) ||
        data.pagination?.items!==pages[0]?.pagination?.items)) {
        await vault(staging,null);
        throw Error("Your Discogs collection changed during import. Please start again.");
      }
      count=Number(data.pagination?.pages || 1);
      if(!Number.isInteger(count)||count>200||count<1 || (page<count && !data.releases.length))throw Error("Discogs returned an incomplete collection. Try again.");
      if(page===1){
        const fingerprint=JSON.stringify([data.pagination?.items,data.releases.map(r=>[r?.id,r?.instance_id])]);
        if(!saved || saved.fingerprint!==fingerprint || Date.now()-saved.start>3600000) saved={start:Date.now(),n:0,fingerprint};
      }
      pages.push(data);
      if (count>1 && page>saved.n) {
        await vault(staging+"/"+page,data);
        await vault(staging,{...saved,n:page});
        if(page<count) await pause(Number(data.rateLimit?.remaining)<5 ? 2400 : 1050);
      }
    }
    guard();
    const expected=Number(pages[0]?.pagination?.items);
    if (Number.isFinite(expected) && pages.reduce((n,p)=>n+p.releases.length,0)!==expected) {
      await vault(staging,null);
      throw Error("Discogs returned fewer entries than expected. Start the import again.");
    }
    const wants=await callDiscogsApi({action:"wantlist",username:user,page:1,perPage:1,...auth}).catch(()=>null);
    guard();
    const clearPending = () => {
      vault(staging,null).catch(()=>{});
      pages.forEach((_,i)=>vault(staging+"/"+(i+1),null).catch(()=>{}));
    };
    const plan=await preview(user,pages,wants?.pagination?.items ?? null);
    guard();
    if(!plan) { clearPending(); return null; }
    await checkpoint();
    guard();
    for(const page of pages) page.releases=page.releases.filter(row=>row?.basic_information?.title && discogsReleaseNumber(row.basic_information.id || row.id));
    // A skipped-only page must not terminate the import before the next page.
    const valid = pages.flatMap(page=>page.releases);
    const commitPages = [{releases:valid,pagination:{pages:1,items:valid.length}}];
    const links=importLinks(user);
    return {pages:commitPages, link:links.link, finish(){
      links.finish();
      clearPending();
      if(plan.wants) void mergeWantlist(user).then(()=>{
        if (scope()===key && shopping().notice) showToast("Wantlist · "+shopping().notice);
      });
    }};
  }
  function shelf() {
    let count=0;
    const due=[], attention=[];
    for(const id of state.crateIds){
      const rows=copies(id);
      count+=rows.length;
      if(rows.some(loanDue)) due.push(id);
      if(rows.some(c=>c.uncertain || c.status==="Needs review")) attention.push(id);
    }
    const pending=(ids,text)=>ids.length?`<details><summary>${text} · ${ids.length}</summary>
      ${ids.map(id=>`<button type="button" data-eg-copy="${h(id)}">${h(ALBUMS[id]?.title)}</button>`).join("")}</details>`:"";
    return `<div class="eg-copy-strip">${count?`<span>${count} physical ${count===1?"copy":"copies"}</span>`:
      '<span>Start with a scan or import your Discogs collection and wantlist below.</span>'}
      ${pending(due,"Loans due")}${pending(attention,"Check Discogs")}
      ${undo?.key===scope()?'<button type="button" data-copy-action="undo">Undo removal</button>':""}
    </div>`;
  }
  function settings(){
    return `<div class="sa-settings-row eg-copy-settings">
      ${isDiscogsConnected()?`<label class="eg-check"><input type="checkbox" data-auto-discogs ${book().policy[remote()]?"checked":""}>Sync confirmed additions to @${h(state.discogsUsername)}</label>
      <p>Add to Shelf and Bought sync only confirmed releases. Removals always stay separate.</p>`:""}
      <details><summary>More · Discogs and shelf recovery</summary>
        <p>Changing or removing a local copy never removes it from Discogs.</p>
        <div class="eg-copy-tabs">
          <button type="button" data-copy-action="transfers">Transfers and reconciliation</button>
          <button type="button" data-copy-action="csv">Export shelf CSV</button>
        </div>
        <p>The private backup includes your shelf, wantlist, notes, copy photos and listening data on this device.</p>
        <div class="eg-copy-tabs">
          <button type="button" data-copy-action="download">Export backup</button>
          <button type="button" data-copy-action="restore">Restore file</button>
          <button type="button" data-copy-action="snapshot">Undo last import</button>
        </div>
      </details></div>`;
  }
  document.addEventListener("click",async e=>{
    const el=e.target.closest?.("[data-eg-copy], [data-copy-action]");
    if(!el) return;
    try {
      if(el.dataset.egCopy) return open(el.dataset.egCopy);
      switch(el.dataset.copyAction){
        case "undo": restoreUndo(); break;
        case "download": download(); break;
        case "csv": exportDiscogsCsv(state.crateIds); break;
        case "transfers": {
          state.activeTab="social";state.socialSection="transfers";
          render(); refreshSocialData();
          break;
        }
        case "snapshot": await restore(); break;
        case "restore": {
          const input=document.createElement("input"), key=scope();
          input.type="file"; input.accept=".json";
          input.onchange=async()=>{
            try {
              const file=input.files[0];
              if(!file || file.size>64e6)throw Error("Select a backup under 64 MB.");
              const data=fromFile(await file.text());
              if(scope()===key) await restore(data);
            } catch(e){showToast(e.message);}
          };
          input.click();
          break;
        }
      }
    } catch(e){showToast(e.message);}
  });
  document.addEventListener("change",e=>{
    if(e.target.matches?.("[data-auto-discogs]") && isDiscogsConnected()){
      book().policy[remote()]=e.target.checked;
      if(!write())e.target.checked=!e.target.checked;
    }
  });
  window.egCopies = {button,list,shelf,settings,prepare,checkpoint,remember,canRemove,added,bought,
    mayUnlink,unlinked,canCorrect,corrected,reviewEdition};
})();
