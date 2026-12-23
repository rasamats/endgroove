// The pressing guide works from public release records and explicitly saved observations.
// Only public Discogs IDs and page numbers are sent to the evidence endpoint.
(() => {
  "use strict";
  const esc = escapeHtml;
  const key = s => String(s || "").normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const ids = d => (d?.identifiers || []).filter(i => /matrix|runout/i.test(i.type));
  const grooves = d => ids(d).filter(i => !/\blabel\b/i.test(i.desc) || /runout|etched|stamped/i.test(i.desc));
  const plant = d => (d?.companies || []).filter(c => /^pressed by$/i.test(c.role)).map(c => c.name).join(" · ");
  const clean = v => /^(?:—|-|LP|unknown|none|n\/a|r\d+)$/i.test(String(v).trim()) ? "" : String(v || "");
  const unique = list => [...new Set(list.filter(Boolean))];
  const snapshot = new Map();
  // Keep the legacy guest queue. Account handles cannot include an @ prefix.
  const storageKey = () => "eg.edition-review.v1:" + (state.username === "local" ? "@local" : state.username || "local");
  const releaseOf = a => shelfIdentity(a).release;
  const releaseLink = id => "https://www.discogs.com/release/" + id;
  const link = (url, title) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(title)} ↗</a>`;
  const button = (action, title, css = "") => `<button type="button" data-eg-ed="${esc(action)}" class="${css}">${esc(title)}</button>`;
  const url = n => "https://support.discogs.com/hc/en-us/articles/" + n;
  let dialog, session;
  function markings(a) {
    const p = a.pressing || {};
    const live = snapshot.get(releaseOf(a));
    // Keep the collector's own transcriptions searchable even when the
    // community release is incomplete or has no matching variant yet.
    const documented = live ? ids(live).map(i => i.value) : [];
    if (Array.isArray(p.matrixValues)) documented.push(...p.matrixValues);
    const values = [p.matrixRunout, p.runoutSample, p.runoutMatrix, ...(Array.isArray(p.hallmarks) ?
      p.hallmarks.filter(v => /^matrix\s*\/\s*runout\b/i.test(v)) : [])];
    const legacy = values.map(v => clean(v).replace(/^matrix\s*\/\s*runout\s*:\s*/i, ""))
      .filter(v => key(v) && key(v) !== key(a.catalogNo) && key(v) !== key(p.catalog));
    return unique([...documented,...legacy]);
  }
  function matches(a, query) {
    const q = key(query);
    return !!q && markings(a).some(v => key(v).includes(q));
  }
  function lookup(query, criteria = {}) {
    if (key(query).length < 2) return [];
    return state.crateIds.map(k => ALBUMS[k]).filter(a => a && matches(a, query) &&
      Object.entries(criteria).every(([field,value]) => !value ||
        key(a[field] || a.pressing?.[field]).includes(key(value))))
      .map(a => ({...shopItem(a), genre:a.genre, shelfMatrix:true}));
  }
  function queueItems() {
    try {
      const items = JSON.parse(localStorage.getItem(storageKey()) || "[]");
      if (Array.isArray(items)) return items.filter(i => i?.album?.title && typeof i.album.id === "string");
    } catch {}
    return [];
  }
  function writeQueue(items) {
    try { localStorage.setItem(storageKey(), JSON.stringify(items)); return true; }
    catch { return false; }
  }
  function save(a, photo = "", s = session) {
    const items = queueItems(), entry = items.find(r => r.album.id === (s?.reviewId || a.id));
    const album = shopItem(a);
    // No implicit snapshot from the camera or the album image.
    if (!entry) items.unshift({album, images:[], saved:Date.now()});
    const row = entry || items[0];
    row.album = s?.reviewId ? {...album,id:s.reviewId} : album;
    if (photo) row.images = [...(row.images || []), photo];
    if (s?.album.id === a.id) row.clues = [s.sideA, s.sideB];
    return writeQueue(items);
  }
  function queue() {
    const items = queueItems();
    if (!items.length) return "";
    return `<details class="eg-review"><summary>Verify later · ${items.length}</summary>
      <p>Private on this device</p>
      ${items.map((item,n) => `<div>${button("review-" + n,item.album.artist + " · " + item.album.title)}
        ${button("remove-" + n,"Remove")}</div>`).join("")}</details>`;
  }
  function guide(a) {
    const pending = scanGuess(a) || !releaseOf(a);
    const saved = queueItems().some(row => row.album.id === a.id);
    return `<section class="eg-proof">
      <div><small>Field guide · ${pending ? "Check the pressing" : "Discogs #" + esc(releaseOf(a))}</small>
      <h3>Which year is my copy?</h3>
      <p>${pending ? "A cover or track can identify the album. The year is still a lead." :
        "Compare this issue with other editions using the label and both runouts."}</p></div>
      <div>${button("open","Identify my pressing ↗","eg-go")}${button("save", saved ? "Saved · Add photos" : "Verify later")}</div>
    </section>`;
  }

  // Compare like fields only. Missing data is never a difference.
  function nextCheck(a,b) {
    if (!a) return "Start with the catalog number on the label, then check both sides of the vinyl.";
    const values = (d,type) => d.identifiers.filter(i => i.type === type).map(i => i.value);
    if (b) {
      for (const [where,left,right] of [
        ["catalog number",[a.cat],[b.cat]],
        ["barcode",values(a,"Barcode"),values(b,"Barcode")],
        ["label code",values(a,"Label Code"),values(b,"Label Code")],
        ["runout",grooves(a).map(i=>i.value),grooves(b).map(i=>i.value)],
        ["pressing plant",[plant(a)],[plant(b)]],
        ["release market printed on the label or sleeve",[a.country],[b.country]],
        ["format",[a.format],[b.format]]
      ]) {
        const x = left.find(v=>key(v) && !right.some(r=>key(v)===key(r)));
        const y = right.find(v=>key(v) && !left.some(l=>key(v)===key(l)));
        if (x && y) return "Compare the " + where + ". #" + a.release + " lists “" + x + "” and #" + b.release +
          " lists “" + y + "”. Look for a second clue before deciding.";
      }
      return "Both entries need a closer look. Compare the label rim text, logo and runout variants against the photos and notes.";
    }
    const etching = grooves(a)[0];
    return etching ? "Look for “" + etching.value + "”" + (etching.desc ? " (" + etching.desc + ")" : "") +
      ". Then check the other side. Additional variants may be listed." :
      "No clear deadwax entry here. Compare the printed catalog number, rim text and sleeve photos with other editions.";
  }
  function evidence(d) {
    if (!d) return "";
    const marks = ids(d);
    const others = d.identifiers.filter(i => !marks.includes(i));
    function listing(items) {
      return items.map(i => `<dt>${esc(i.desc || i.type)}${i.desc ? " · " + esc(i.type) : ""}</dt><dd>${esc(i.value)}</dd>`).join("");
    }
    return `<section class="eg-issue"><small>${link(releaseLink(d.release), "Discogs #" + d.release)}</small>
      <h3>${esc(d.date || "Year unknown")} · ${esc(d.country || "Market unknown")}</h3>
      <p>${esc([d.label,d.cat,d.format].filter(Boolean).join(" · "))}</p>
      <div class="eg-evidence" data-evidence="${d.release}"></div>
      ${d.photos.length ? `<div class="eg-photos">${d.photos.map((photo,i) => `<a href="${esc(photo.large)}" target="_blank" rel="noopener noreferrer">
        <img loading="lazy" src="${esc(photo.small || photo.large)}" alt="Discogs photo ${i+1} of release ${d.release}" width="86" height="86"></a>`).join("")}</div>` :
        "<p>No photos supplied here. Check the Discogs release for updates.</p>"}
      <details open><summary>Matrix &amp; runout · ${marks.length}</summary>
        ${marks.length ? `<dl>${listing(marks)}</dl>` : "<p>Unknown for this release.</p>"}</details>
      ${others.length ? `<details><summary>Label codes &amp; other clues · ${others.length}</summary><dl>${listing(others)}</dl></details>` : ""}
      <details><summary>Pressing plant · ${esc(plant(d) || "Unknown")}</summary>
        <dl>${d.companies.map(c=>`<dt>${esc(c.role)}</dt><dd>${c.id ? link("https://www.discogs.com/label/" + c.id,c.name) : esc(c.name)} ${esc(c.number)}</dd>`).join("")}</dl>
        <p>Only an explicit Pressed By credit is used for the plant.</p></details>
      ${d.notes ? `<details><summary>Collector notes</summary><p class="eg-notes">${esc(d.notes)}</p></details>` : ""}
      ${d.truncated ? "<p>Long record. Open Discogs for the remaining entries.</p>" : ""}
      ${button("use-" + d.release, "This is my copy · #" + d.release, "eg-go")}
    </section>`;
  }
  const help = `<details class="eg-field">
    <summary>How to read an LP, from sleeve to deadwax</summary>
    <ol>
      <li><b>Separate three dates.</b> The album’s debut, a reissue’s release and the day a physical disc was pressed can differ. ℗ refers to the recorded sound. © can describe the packaging. Both dates may survive on later reissues. Only use a year tied to a matching edition. Even that may span multiple manufacturing runs.</li>
      <li><b>Start with the disc.</b> Read the catalog number on the center label. Note mono or stereo, speed, vinyl color, disc count, side numbering and any special mix. Keep prefixes and suffixes. A catalog number can span a long series of reissues.</li>
      <li><b>Compare the label design.</b> Look at logo shape, typeface, line breaks in song titles, perimeter text, addresses and rights societies. Match the printing on both faces against photographs. The country field usually describes the sales market. Check the manufacturing credit separately.</li>
      <li><b>Read the deadwax.</b> Tilt the smooth ring between the music and the label under a lamp. Rotate the record. Write down every group of letters, numbers, signatures and symbols on each side. Keep etched and stamped sections distinct, including crossed-out marks. Check the actual vinyl even when a similar matrix is printed on the label.</li>
      <li><b>Follow the manufacturing trail.</b> Compare runouts with each listed variant. Different cuts or stampers can share one release page. A small suffix alone rarely settles the year. Check any engineer initials or plant markings against the linked company pages and release notes. Cutting, mastering, pressing and distribution are separate jobs.</li>
      <li><b>Check the jacket last.</b> Compare spine, printer, barcode, inserts and club markings. A jacket or inner sleeve can be swapped. A matching barcode can cover more than one version. If disc and cover conflict, save photos and leave the edition open.</li>
    </ol>
    <p>Discogs guides · ${link(url("360005055093"),"Dates")} · ${link(url("360005054893"),"Identifiers")} · ${link(url("11311682608909"),"Variants")}</p>
  </details>`;
  function observedSide(i) {
    const m = i.desc.match(/\b(?:side|runout)\s*[:#-]?\s*([a-z1-4])\b/i);
    return m ? "ABCD"[Number(m[1])-1] || m[1].toUpperCase() : "";
  }
  // A partial inscription is evidence, never an automatic verification.
  function explain(s) {
    const clues = [key(s.sideA),key(s.sideB)];
    if (!clues.some(Boolean)) return "";
    const editions = [s.initial,s.other].filter(Boolean);
    if (!editions.length) return "Choose an edition to check its listed inscriptions.";
    if (clues.some(q=>q.length<3)) return "Add a few characters from each side to narrow the year.";
    const candidates=editions.filter(d=>clues.every((q,n)=>grooves(d).some(i=>
      observedSide(i)==="AB"[n] && key(i.value).includes(q))));
    if (!candidates.length) return "No displayed issue clearly lists both fragments on the indicated sides. Compare the photos and look for more variants.";
    if (candidates.length>1) return "Both displayed editions list these fragments. Compare the label design and pressing plant before choosing a year.";
    const d=candidates[0];
    return "Both fragments appear on the indicated sides of #" + d.release + (d.date ? " ("+d.date+")" : " (undated)") +
      ". Check that they belong to the same variant and that the label matches. Other editions may share these marks.";
  }
  function showMatches(s) {
    const result=dialog.querySelector("[data-eg-explanation]");
    if (result) result.textContent=explain(s);
    for (const box of dialog.querySelectorAll("[data-evidence]")) {
      const d = snapshot.get(box.dataset.evidence);
      if (!d) continue;
      const html = [s.sideA,s.sideB].map((q,n) => {
        const needle = key(q);
        if (!needle) return "";
        const side = n === 0 ? "A" : "B";
        const hits = grooves(d).filter(i=>key(i.value).includes(needle));
        const labels = hits.filter(i=>!observedSide(i) || observedSide(i)===side);
        const text = labels.length ? "Found in " + unique(labels.map(i => i.desc || "unspecified side")).slice(0,4).join(", ") :
          hits.length ? "Found under another side. Check orientation." : "No listed match. Some variants may be missing.";
        return `<p><b>${side}</b> · ${esc(text)}</p>`;
      }).join("");
      box.innerHTML = html;
    }
  }
  function choices(s) {
    const needle = key(s.filter), items = s.rows.filter(row=>row.release !== s.release &&
      key([row.date,row.cat,row.country,row.format,row.label,row.release].join(" ")).includes(needle));
    const select = dialog.querySelector("[data-choices]");
    select.innerHTML = `<option value="">${items.length ? "Compare a second issue · " + items.length : "No further matches here"}</option>` +
      items.map(row=>`<option value="${esc(row.release)}" ${s.other?.release === row.release ? "selected" : ""}>${esc([row.date || "Undated",row.country,row.cat,row.label,row.format,"#" + row.release].filter(Boolean).join(" · "))}</option>`).join("");
    select.disabled = s.loading || !items.length;
  }
  function draw(s) {
    if (session !== s) return;
    const y = dialog.scrollTop, focus = document.activeElement?.dataset?.clue;
    const entry = queueItems().find(r=>r.album.id === s.reviewId);
    const album = s.album;
    const master = s.master && "https://www.discogs.com/master/" + s.master;
    const credit = master ? link(master,"All versions") : link(discogsSearchUrl([album.artist,album.title].join(" ")),"Search Discogs");
    const title = s.initial?.date || (clean(album.year) ? album.year + "?" : "Year unknown");
    const images = (entry?.images || []).filter(img=>/^data:image\/jpeg;base64,[\w+/=]+$/.test(img));
    dialog.innerHTML = `<header><div><small>Endgroove / Field guide</small><h2 id="eg-which-title">Which year is my copy?</h2></div>
      ${button("close","Close")}</header>
      <article>
      <h3>${esc(album.title)} · ${esc(album.artist)}</h3>
      <p>${esc([title,clean(album.label),clean(album.catalogNo)].filter(Boolean).join(" · "))}</p>
      <p>${s.initial?.date ? "This is the release date of the listed edition. Check it against your disc." :
        "Treat any suggested year as a lead until the edition is confirmed."}
        ${s.release ? link(releaseLink(s.release),"Discogs #" + s.release) + " · " : ""}${credit}</p>
      ${help}
      <div class="eg-next"><small>Check next</small><p>${esc(nextCheck(s.initial || s.other,s.initial && s.other))}</p></div>
      <h3>Read both sides</h3><p>Tilt the disc under a light. Enter any part of the inscription near the label. Check symbols and variant numbers by eye.</p>
      <div class="eg-pair">${["A","B"].map(side=>`<label>Side ${side}<input data-clue="side${side}" maxlength="160" placeholder="Runout fragment" value="${esc(s["side" + side])}"></label>`).join("")}</div>
      <p>Partial matches ignore spacing and punctuation. Entries without a side description may belong to either side.</p>
      <div class="eg-next" role="status" data-eg-explanation></div>
      <div class="eg-actions">${button("save",entry ? "Update saved clues" : "Verify later")}
        <label>Add photo<input type="file" accept="image/*" class="sr-only" data-proof-photo></label>
        ${entry ? button("forget","Remove from review") : ""}</div>
      <p>Only photos you add here are kept with your clues, on this device.</p>
      ${images.length ? `<div class="eg-photos">${images.map((photo,n)=>`<button type="button" data-eg-ed="photo-${n}"><img src="${photo}" alt="Your saved photo ${n+1}"></button>`).join("")}</div>` : ""}
      <h3>Compare editions</h3>
      ${s.rows.length || s.page ? `<label>Filter loaded editions<input data-clue="filter" placeholder="Country, catalog, year, label or format" value="${esc(s.filter)}"></label>` : ""}
      <select aria-label="Compare with another edition" data-choices></select>
      ${s.pages > s.page && !s.loading ? button("more","Load more editions · " + s.page + " of " + s.pages) : ""}
      <div role="status" class="eg-status">${esc(s.loading || s.error || s.message || "")}</div>
      ${s.error ? button("retry","Try again") : ""}
      ${!s.initial && !s.loading ? `<p>Check the release page for photos or enter a Discogs release number to compare a specific issue.</p>` : ""}
      <form data-release-form><label>Discogs release number<input name="rid" inputmode="numeric" placeholder="e.g. 249504" required pattern="[1-9][0-9]{0,10}"></label><button ${s.loading?"disabled":""}>Look up</button></form>
      <div class="eg-pair">${evidence(s.initial)}${evidence(s.other)}</div>
      <p>Release information and images courtesy of Discogs contributors. Variant lists and dates can change. When clues conflict, leave your copy in review.</p>
      </article>`;
    choices(s);
    showMatches(s);
    dialog.querySelector(".eg-field").open = s.help;
    dialog.querySelector(".eg-field").ontoggle = e=> { s.help = e.target.open; };
    if (["sideA","sideB","filter"].includes(focus)) dialog.querySelector('[data-clue="' + focus + '"]')?.focus({preventScroll:true});
    dialog.scrollTop = y;
  }

  async function request(q) {
    const url = "/.netlify/functions/editions?" + new URLSearchParams(q);
    const res = await fetch(url);
    if (res.status === 429) throw new Error("Discogs is busy. Try again in a minute.");
    if (!res.ok) throw new Error("Couldn’t load the release data. You can still use the guide.");
    return res.json();
  }
  async function details(release) {
    if (snapshot.has(release)) return snapshot.get(release);
    const d = await request({release});
    if (d.release !== release) throw Error("Release number mismatch.");
    if (snapshot.size >= 120) snapshot.delete(snapshot.keys().next().value);
    snapshot.set(release,d);
    return d;
  }
  async function populate(s, target = "") {
    if (s.loading) return;
    s.loading = "Reading Discogs entries…";
    s.error = s.message = "";
    s.retry = target;
    draw(s);
    try {
      if (target && target !== "more") {
        s.other = target === s.release ? null : await details(target);
      } else {
        if (s.release && !s.initial) {
          s.initial = await details(s.release);
          s.master = s.initial.master || s.master;
        }
        if (session !== s) return;
        if (s.master) {
          const list = await request({master:s.master, page:s.page+1});
          s.rows = [...s.rows, ...list.versions];
          s.page = list.page;
          s.pages = list.pages;
        } else {
          const result = await callDiscogsApi({ action:"search", artist:s.album.artist,
            query:s.album.title,...getDiscogsAuthPayload() });
          s.rows = result.results.map(r=>({...r,release:r.releaseId,cat:r.catno,date:r.year})).filter(r=>/^\d+$/.test(r.release));
          s.message = "Title search only. Open each candidate to check that the artist and album agree.";
        }
      }
    } catch (e) {
      s.error = e?.message?.startsWith("Discogs is busy") ? e.message : "Discogs data unavailable. You can still read the guide and save clues.";
    } finally {
      s.loading = "";
      draw(s);
    }
  }

  function correct(s, d) {
    let a = ALBUMS[s.album.id] || s.album;
    let onShelf = state.crateIds.includes(a.id);
    if (!d || !d.release || s.user !== storageKey() || releaseOf(a) !== s.release) return;
    const warn = text => { s.error = ""; s.message = text; draw(s); dialog.querySelector(".eg-status").scrollIntoView({block:"nearest"}); };
    const same = d.release === s.release;
    const sameAlbum = s.master && d.master ? s.master === d.master :
      key(a.title) === key(d.title) && key(a.artist.replace(/\s*\(\d+\)$/,"")) === key(d.artist.replace(/\s*\(\d+\)$/,""));
    if ((!same && !sameAlbum) || !/vinyl/i.test(d.format)) return warn("Choose a vinyl edition of the same album. Search Lookup to open a different record.");
    if (state.storyLoadingId === a.id || state.discogsSyncBusyId === a.id || state.discogsBusy) return warn("Finishing another update. Please try again in a moment.");
    // A scan in a shop can resolve to a different edition than the one already
    // at home. Never let choosing a comparison replace that saved record.
    const separate = !same && onShelf && (state.lastScanMatch && a.id === state.lastIdentifiedAlbumId ||
      (typeof shopping === "function" && shopping().store && !shopping().details));
    if (separate) {
      a = {...a, id:"edition-" + crypto.randomUUID()};
      onShelf = false;
    }
    if (onShelf && !same && window.egCopies?.canCorrect(a.id) === false) { dialog.close(); return; }
    const linked = state.discogsCollectionIds.includes(a.id) || state.discogsInstanceMap[a.id];
    const note = separate ? "Use this edition for the lookup? Your existing copy on My Shelf will stay unchanged." : onShelf ? (same ? "Confirm this shelf copy?" : "Replace the edition on your shelf? Your copy details, rating and crate stay in place.") :
      "Confirm the edition for this lookup? You can add it to your shelf separately.";
    if (!window.confirm([note, "Discogs #" + d.release + " · " + [d.date || "Year unknown", d.country,d.cat].filter(Boolean).join(" · "),
        !same && linked ? "This disconnects the previous Discogs copy here. Your Discogs collection stays unchanged. Reconcile it separately." :
        "No changes will be sent to Discogs."].join("\n\n"))) return;

    // Use the same local identity so crate, rating, loan and purchase data follow the copy.
    const safe = value => String(value || "").replace(/[<>]/g,"");
    const p = {catalog:safe(d.cat) || "—", country:safe(d.country) || "—", format:safe(d.format),
      matrixValues: ids(d).map(i=>safe(i.value)), plants:safe(plant(d)) || "Unknown",
      plantSource:plant(d) ? "Discogs" : "", editionName:safe([d.date,d.label,d.format].filter(Boolean).join(" · ")),
      hallmarks:d.identifiers.slice(0,6).map(i=>safe(i.type + " · " + i.value))};
    p.runoutSample = safe(grooves(d)[0]?.value) || "Unknown";
    const updated = normalizeAlbum({...a, id:a.id, isDiscogsImport:true, year:d.date.slice(0,4) || "Unknown",
      catalogNo:p.catalog, country:p.country, label:safe(d.label) || "—", formats:p.format, pressing:p,
      pressingUnconfirmed:false, editionChecked:d.release, discogsReleaseId:d.release,
      discogs:{releaseId:d.release, masterId:d.master},
      ...(!same ? {cover:d.photos[0]?.large || a.cover,backCover:"",storyLoaded:false,sessionFacts:[],bestPressings:[],
        tagline:"",story:[],tracks:[],personnel:[],ratings:{},recordingNotes:"",historicalImportance:"",titleOrigin:"",genreInfluence:"",translations:{}} : {})});
    ALBUMS[a.id] = state.importedAlbums[a.id] = updated;
    if (!same) {
      state.discogsCollectionIds = state.discogsCollectionIds.filter(k=>k!==a.id);
      delete state.discogsInstanceMap[a.id];
      delete state.albumPricesCache[a.id];
      if (onShelf || linked) window.egCopies?.corrected(a.id);
    }
    state.pressingVerified[a.id] = true;
    if (separate) state.lastIdentifiedAlbumId = a.id;
    if (state.lastIdentifiedAlbumId === a.id) {
      state.lastLookupWasScan = false;
      state.lastScanMatch = null;
    }
    const queue = queueItems(), kept = queue.find(row=>row.album.id === s.reviewId);
    if (kept?.images?.length) {
      // Review photos are private. Keep them on this device until the collector removes them.
      kept.album = shopItem(updated);
      writeQueue(queue);
    } else if (kept) writeQueue(queue.filter(row=>row!==kept));
    dialog.close();
    persistCrate();
    openAlbumStory(a.id);
    showToast(onShelf ? "Edition confirmed on My Shelf" : "Edition selected");
  }

  function show(album,reviewId=album?.id) {
    if (!album) return;
    const entry = queueItems().find(row=>row.album.id === reviewId);
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "eg-which";
      dialog.setAttribute("aria-labelledby","eg-which-title");
      document.body.append(dialog);
      dialog.addEventListener("close",()=>{session=null; dialog.replaceChildren();});
      dialog.oninput = event => {
        const field = event.target.dataset.clue;
        if (!session || !field) return;
        session[field] = event.target.value;
        if (field === "filter") choices(session);
        else showMatches(session);
      };
      dialog.onsubmit = e => {
        e.preventDefault();
        const id = e.target.elements.rid.value.trim();
        if (/^[1-9]\d{0,10}$/.test(id)) populate(session,id);
      };
      dialog.onchange = async event => {
        const s = session, input = event.target;
        if (!s) return;
        if (input.hasAttribute("data-choices")) {
          if (input.value) populate(s,input.value);
          else { s.other = null; draw(s); }
        }
        if (input.hasAttribute("data-proof-photo") && input.files[0]) {
          let result;
          try { result = await compressPhotoFile(input.files[0],1024,.77); } catch {}
          if (s !== session || s.user !== storageKey()) return;
          s.message = !result?.dataUrl?.startsWith("data:image/jpeg;base64,") ? "Choose a readable JPEG or PNG." :
            save(s.album,result.dataUrl) ? "Photo saved on this device." : "Storage is full. Photo was not saved.";
          s.error = "";
          draw(s);
        }
      };
    }
    const s = session = {album,reviewId,tab:state.activeTab,user:storageKey(),release:releaseOf(album),master:shelfIdentity(album).master,
      sideA:entry?.clues?.[0] || "",sideB:entry?.clues?.[1] || "",page:0,pages:0,rows:[],filter:"",help:false};
    populate(s);
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function afterRender() {
    if (session && (session.user !== storageKey() || session.tab && state.activeTab !== session.tab)) dialog.close();
  }
  document.addEventListener("click",event=>{
    const action = event.target.closest?.("[data-eg-ed]")?.dataset.egEd;
    if (!action) return;
    const s = dialog?.open ? session : null;
    const album = s?.album || ALBUMS[state.selectedAlbumId];
    if (action === "open") show(album);
    if (action === "close") dialog.close();
    if (action === "save" && album) {
      if (!s && queueItems().some(r=>r.album.id === album.id)) return show(album);
      const ok = save(album);
      if (!s) {
        showToast(ok ? "Saved under Verify later in Lookup" : "Storage full. Review was not saved.");
        if (ok) event.target.closest("button").textContent = "Saved · Add photos";
      } else {
        s.error = "";
        s.message = ok ? "Saved under Verify later in Lookup." : "Storage full. Changes were not saved.";
        draw(s);
      }
    }
    const index = Number(action.split("-")[1]);
    if (action.startsWith("review-")) {
      const saved = queueItems()[index]?.album;
      if (!saved) return;
      const existing = ALBUMS[saved.id];
      if (existing && releaseOf(existing) === saved.releaseId) return show(existing);
      // Rebuilding a search result normally assigns a canonical Discogs ID.
      // Keep the review key so photos and clues survive a cold start.
      const restored = normalizeAlbum(albumFromSearchHit(saved));
      restored.pressingUnconfirmed = !!saved.pressingUnconfirmed;
      if (restored.id !== saved.id && ALBUMS[restored.id]) restored.id="review-"+crypto.randomUUID();
      show(restored,saved.id);
    }
    if (action.startsWith("remove-") || action === "forget") {
      if (!window.confirm("Remove this review and its saved photos?")) return;
      if (writeQueue(queueItems().filter((r,n) => s ? r.album.id !== s.reviewId : n !== index))) {
        if (s) dialog.close();
        render();
      }
    }
    if (!s) return;
    if (action === "retry") populate(s,s.retry);
    if (action === "more") populate(s,"more");
    if (action.startsWith("use-")) correct(s, [s.initial,s.other].find(d=>d?.release === String(index)));
    if (action.startsWith("photo-")) event.target.closest("button").classList.toggle("eg-zoom");
  });
  window.egEditions = { matches, lookup, guide, queue, afterRender, show, storageKey, nextCheck, explain };
})();
