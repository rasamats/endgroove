// This script loads once. The dock and scroller survive replacement of the view.
(() => {
  const viewport = document.getElementById("app-viewport");
  const dock = document.querySelector("nav.glass-bar");
  if (!viewport || !dock) return;
  const tabs = [...dock.querySelectorAll("[data-tab]")];
  const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let currentTab, lastY = viewport.scrollTop, savedTop = null, returningUntil = 0;
  let origin, activeRow, flash, flashEnd, flashTimer, motionTimer;

  function compact(value) {
    dock.classList.toggle("eg-compact", value);
  }

  viewport.addEventListener("scroll", () => {
    const y = Math.max(0, Math.min(viewport.scrollTop, viewport.scrollHeight - viewport.clientHeight));
    if (y < 20) compact(false);
    if (Math.abs(y - lastY) >= 12 || !y) {
      compact(y > 54 && y > lastY);
      lastY = y;
    }
    if (y < 2) returningUntil = 0;
    if (y > 6 && performance.now() >= returningUntil) savedTop = null;
  }, {passive:true});

  // A second tap reverses a jump, even while the first smooth scroll is in flight.
  function tap(tab) {
    if (tab !== state.activeTab) return tab === origin?.tab && back();
    const results = document.getElementById("lookup-result-list");
    const position = savedTop;
    if (position) {
      savedTop = null;
      returningUntil = 0;
    } else if (viewport.scrollTop > 2 || results?.scrollTop > 2) {
      savedTop = {outer:viewport.scrollTop, inner:results?.scrollTop || 0};
      returningUntil = performance.now() + 1400;
    } else {
      return false; // Preserve the fresh Lookup action when already at the top.
    }
    const behavior = reduced() ? "instant" : "smooth";
    results?.scrollTo({top:position?.inner || 0, behavior});
    viewport.scrollTo({top:position?.outer || 0, behavior});
    return true;
  }

  // Hold a stable row key rather than a DOM node or a selector made from user data.
  const rowKeys = [
    "data-open-crate-album", "data-wanted-open", "data-recent-key", "data-search-hit-idx",
    "data-social-open-album", "data-hot-spin-id", "data-open-record", "data-crate-album-id",
    "data-open-identified-story"
  ];
  const rowSelector = rowKeys.map(k => "[" + k + "]").join(",");
  viewport.addEventListener("click", e => {
    activeRow = e.target.closest?.(rowSelector);
    // Safari need not focus a tapped button. Hold the source through bubbling.
    setTimeout(() => { activeRow = null; }, 0);
  }, true);

  // Lookup results, public shelves and Hot & Spinning can scroll independently.
  // Save both axes without keeping references to the old view.
  function scrollParents(row) {
    const parents = [];
    for (let node = row?.parentElement; node && node !== viewport; node = node.parentElement) parents.push(node);
    return parents;
  }

  const sameRows = (attr, value) =>
    [...viewport.querySelectorAll("[" + attr + "]")].filter(n => n.getAttribute(attr) === value);
  function rememberRow(albumId) {
    origin = null;
    if (!["crate","scan","social"].includes(state.activeTab)) return;
    const row = activeRow || document.activeElement?.closest?.(rowSelector);
    if (!row || !viewport.contains(row)) return;
    const key = rowKeys.find(k => row.hasAttribute(k));
    const value = row.getAttribute(key);
    origin = {
      key, value, index:sameRows(key,value).indexOf(row), albumId, tab:state.activeTab,
      user:state.username, top:viewport.scrollTop,
      scrolls:scrollParents(row).map(n => [n.scrollLeft, n.scrollTop]),
      offset:row.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
      expanded:!!document.getElementById("recent-records")?.classList.contains("sa-expanded"),
      panels:[...viewport.querySelectorAll("details[id][open]")].map(node => node.id)
    };
  }

  function rowFor(point) {
    const nodes = sameRows(point.key,point.value);
    return nodes[point.index] || nodes[0];
  }

  function highlight(point) {
    const row = rowFor(point);
    if (!row) return;
    row.classList.add("eg-return-row");
    row.style.animationDelay = Math.min(0, flashEnd - performance.now() - 1500) + "ms";
  }

  function back() {
    if (!origin || state.activeTab !== "story" || origin.albumId !== state.selectedAlbumId ||
        origin.user !== state.username) return false;
    const point = origin;
    origin = null;
    state.activeTab = point.tab;
    if (point.tab === "crate") shopping().wantedTab = point.key === "data-wanted-open";
    render();
    for (const id of point.panels) {
      const panel = document.getElementById(id);
      if (panel?.tagName === "DETAILS") panel.open = true;
    }
    if (point.expanded && !document.getElementById("recent-records")?.classList.contains("sa-expanded")) {
      document.getElementById("toggle-recents")?.click();
    }
    const row = rowFor(point);
    scrollParents(row).forEach((node,i) => {
      const [left, top] = point.scrolls[i] || [];
      if (left) node.scrollLeft = left;
      if (top) node.scrollTop = top;
    });
    viewport.scrollTop = row ?
      viewport.scrollTop + row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - point.offset :
      point.top;
    lastY = viewport.scrollTop;
    if (row) {
      row.focus({preventScroll:true});
      flash = point;
      flashEnd = performance.now()+1500;
      highlight(point);
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => {
        rowFor(point)?.classList.remove("eg-return-row");
        flash = null;
      }, 1500);
    }
    return true;
  }

  function afterRender() {
    if (currentTab !== state.activeTab) {
      const slot = tabs.findIndex(b => b.dataset.tab === state.activeTab);
      dock.style.setProperty("--slot", Math.max(0,slot));
      dock.classList.toggle("eg-subview",slot<0);
      if (currentTab) {
        dock.classList.add("eg-moving");
        clearTimeout(motionTimer);
        motionTimer = setTimeout(() => dock.classList.remove("eg-moving"), 320);
      }
      currentTab = state.activeTab;
      compact(false);
      savedTop = flash = null;
      lastY = returningUntil = 0;
    }
    if (flash && flash.user === state.username && flashEnd > performance.now()) highlight(flash);
    if (!origin || currentTab !== "story" || origin.albumId !== state.selectedAlbumId || origin.user !== state.username) {
      origin = null;
      return;
    }
    const button = document.getElementById("back-to-scan");
    if (!button) return;
    const label = origin.key === "data-wanted-open" ? "Wanted" :
      origin.key === "data-search-hit-idx" ? "Results" :
      t({scan:"tabScan",crate:"tabCrate",social:"tabSocial"}[origin.tab]);
    const span = button.querySelector("span") || button.lastChild;
    if (span) span.textContent = label;
  }
  window.egNavigation = {rememberRow, back, tap, afterRender};
  afterRender();
})();
