// Details shared by the full record page and Record Store mode.
(() => {
  const viewport = document.getElementById("app-viewport");
  if (!viewport) return;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let currentHeader, compare;

  function updateHeader(event) {
    if (!currentHeader) return;
    const { hero, mini } = currentHeader;
    const visible = hero.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().top + 1;
    if (mini.hidden === visible) {
      mini.hidden = !visible;
      mini.classList.toggle("is-arriving", visible && event?.type === "scroll");
    }
  }
  viewport.addEventListener("scroll", updateHeader, { passive: true });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updateHeader) : null;

  function decorateRecord(page, hero, album) {
    const sleeve = hero.querySelector(".sa-sleeve");
    const art = sleeve?.querySelector(".sa-jacket img");
    if (!art) return;
    // Use the displayed jacket, including the reverse side. This also works for
    // cross-origin images without reading image pixels or fetching a palette.
    const backdrop = new Image();
    backdrop.alt = "";
    backdrop.className = "eg-jacket-wash";
    backdrop.src = art.src;
    sleeve.prepend(backdrop);
    const glint = document.createElement("span");
    glint.className = "eg-glint";
    glint.setAttribute("aria-hidden", "true");
    glint.setAttribute("data-no-swipe", "");
    sleeve.append(glint);
    function reflect(x, y) {
      if (motion.matches) return;
      const bounds = glint.getBoundingClientRect();
      const angle = Math.atan2(y - bounds.top - bounds.height / 2, x - bounds.left - bounds.width / 2);
      glint.style.setProperty("--eg-angle", angle + "rad");
      glint.classList.add("is-lit");
    }
    const clear = () => glint.classList.remove("is-lit");
    sleeve.addEventListener("pointermove", e => reflect(e.clientX, e.clientY));
    sleeve.addEventListener("pointerdown", e => reflect(e.clientX, e.clientY));
    sleeve.addEventListener("pointerleave", clear);
    sleeve.addEventListener("pointercancel", clear);

    const mini = document.createElement("div");
    mini.hidden = true;
    mini.className = "eg-mini-album";
    mini.innerHTML = '<button type="button" aria-label="Back to album cover"><img alt=""><strong></strong><span></span><b aria-hidden="true">↑</b></button>';
    mini.querySelector("img").src = album.cover || art.src;
    mini.querySelector("strong").textContent = album.title;
    mini.querySelector("span").textContent = [album.artist, album.year].filter(Boolean).join(" · ");
    mini.querySelector("button").onclick = () => {
      viewport.scrollTo({ top: 0, behavior: motion.matches ? "instant" : "smooth" });
      hero.querySelector("#record-hero-cover, #back-to-scan")?.focus({ preventScroll: true });
    };
    page.prepend(mini);
    currentHeader = { hero, mini };
    observer?.observe(hero);
    updateHeader();
  }

  function field(...values) {
    for (const value of values) {
      const text = String(value || "").trim();
      if (text && !/^(?:unknown|n\/a|—|-|none|vinyl lp|lp|0)$/i.test(text)) return text;
    }
    return "";
  }

  function edition(album) {
    const { release, master, name } = shelfIdentity(album);
    const catalog = field(album.pressing?.catalog, album.catalogNo, album.catno);
    return {
      id: album.id, release, master, name, tentative: !!album.pressingUnconfirmed,
      Year: field(album.year),
      Country: field(album.pressing?.country, album.country).replace(/\s*\(\d{4}\)$/, ""),
      Catalog: release && catalog === "r" + release ? "" : catalog,
      Label: field(album.label)
    };
  }

  function matchingEditions(album, hits) {
    const ref = edition(album);
    const found = new Map();
    function add(item, source) {
      if (!item || item === album || (item.id && item.id === ref.id)) return;
      const candidate = edition(item);
      const sameAlbum = ref.master && candidate.master
        ? ref.master === candidate.master
        : ref.name && ref.name === candidate.name;
      if (!sameAlbum) return;
      if (ref.release && candidate.release === ref.release) return;
      // A digital store fallback is not evidence of a vinyl pressing.
      if (!candidate.release && source !== "Shelf" && !candidate.Catalog) return;
      const key = candidate.release ? "release-" + candidate.release : item.id;
      if (!key || found.has(key)) return;
      found.set(key, { ...candidate, source, key });
    }
    for (const id of state.crateIds) add(ALBUMS[id], "Shelf");
    for (const row of state.manualLookupResults) add(row, "Lookup");
    for (const row of hits) add(row, "Discogs");
    return [...found.values()];
  }

  function comparisonRows(ref, other) {
    return ["Year", "Country", "Catalog", "Label"].map(key => {
      const a = ref[key], b = other[key];
      const changed = a && b && a.toLowerCase() !== b.toLowerCase();
      const value = text => key === "Catalog" ? catalogControl(text) : escapeHtml(text || "—");
      return `<tr${changed ? ' class="eg-different"' : ""}>
        <th scope="row">${key}${changed ? '<span class="sr-only"> differs</span>' : ""}</th>
        <td>${value(a)}</td><td>${value(b)}</td></tr>`;
    }).join("");
  }

  function drawComparison(album) {
    const panel = document.getElementById("eg-compare");
    const button = document.getElementById("compare-pressings-btn");
    if (!button || !panel || !compare || !compare.open) return;
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    const choices = matchingEditions(album, compare.results);
    if (!choices.length && !compare.requested && canCallCloudApi()) fetchCandidates(compare, album);
    const ref = edition(album);
    const selected = choices.find(c => c.key === compare.key) || choices[0];
    const option = c => [c.source, c.Year, c.Country, c.Catalog, c.Label, c.release && "#" + c.release].filter(Boolean).join(" · ");
    const noResults = compare.loading ? "Looking for other pressings…" :
      compare.error ? "Couldn’t reach the catalog. Try Lookup again." : "No matching second pressing found. Try a broader search in Lookup.";
    panel.innerHTML = `
      ${selected ? `<label>Compare with
        <select id="eg-edition">${choices.map((c, i) =>
          `<option value="${i}" ${c === selected ? "selected" : ""}>${escapeHtml(option(c))}</option>`).join("")}</select>
      </label>
      <table><thead><tr><th scope="col">Field</th><th scope="col">This copy</th><th scope="col">${selected.source}</th></tr></thead>
        <tbody>${comparisonRows(ref, selected)}</tbody>
      </table>
      <p>Differences are highlighted. A dash marks missing information.</p>
      ${ref.tentative || selected.tentative || scanGuess(album) ? "<p>Scan matches are estimates. Check the label and runout.</p>" : ""}
      ${selected.release ? `<a href="https://www.discogs.com/release/${selected.release}" target="_blank" rel="noopener noreferrer">Discogs #${selected.release} ↗</a>` : ""}
      ` : `<p role="status">${noResults}</p>`}
      <button type="button" class="eg-other">Find more in Lookup →</button>`;
    const select = panel.querySelector("select");
    if (select) select.onchange = () => {
      compare.key = choices[select.selectedIndex].key;
      drawComparison(album);
      panel.querySelector("select").focus({ preventScroll: true });
    };
    panel.querySelector(".eg-other").onclick = () => searchOtherPressings(album);
  }

  async function fetchCandidates(session, album) {
    session.requested = session.loading = true;
    try {
      const data = await callDiscogsApi({ action: "search", artist: album.artist, query: album.title, ...getDiscogsAuthPayload() });
      session.results = Array.isArray(data.results) ? data.results : [];
    } catch {
      session.error = true;
    } finally {
      session.loading = false;
      if (compare === session && session.open) drawComparison(ALBUMS[state.selectedAlbumId]);
    }
  }

  function toggleComparison(album) {
    const panel = document.getElementById("eg-compare");
    if (!panel) return searchOtherPressings(album);
    if (!compare) compare = { id: album.id, viewer: state.username, results: [] };
    compare.open = !compare.open;
    if (!compare.open) {
      document.getElementById("compare-pressings-btn").setAttribute("aria-expanded", "false");
      panel.hidden = true;
      return;
    }
    drawComparison(album);
    panel.scrollIntoView({ block: "nearest", behavior: motion.matches ? "instant" : "smooth" });
  }

  function afterRender() {
    const page = viewport.querySelector("#story-view, #record-store");
    const hero = page?.querySelector(".sa-rec-hero");
    if (hero && currentHeader?.hero === hero) return updateHeader();
    observer?.disconnect();
    currentHeader = null;
    const album = ALBUMS[state.selectedAlbumId];
    if (!hero || !album || compare?.id !== album.id || compare?.viewer !== state.username) compare = null;
    if (!hero || !album) return;
    decorateRecord(page, hero, album);
    if (compare?.open) drawComparison(album);
  }

  window.egAlbum = { afterRender, toggleComparison };
  afterRender();
})();
