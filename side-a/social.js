// Delegate across renders. A normal tap continues to open the original record or lightbox.
(() => {
  const targets = [
    "[data-search-hit-idx]", "[data-open-crate-album]", "[data-social-open-album]",
    "[data-recent]", "[data-wanted-open]", "[data-open-identified-story]",
    "#record-hero-cover", "#store-cover-actions"
  ].join(",");
  let press, menu, spinTimer;
  let eatRelease = false;

  function getRecord(button) {
    const d = button.dataset;
    const hit = d.searchHitIdx !== undefined ? state.manualLookupResults[Number(d.searchHitIdx)]
      : d.recent !== undefined ? shopping().recent[Number(d.recent)]
      : d.wantedOpen ? shopping().wants.get(d.wantedOpen) : null;
    if (hit) {
      const candidate = albumFromSearchHit(hit);
      if (hit.pressingUnconfirmed) candidate.pressingUnconfirmed = true;
      // Reuse rich shelf data but never infer an exact pressing from a scan.
      const stored = ALBUMS[candidate.id];
      const album = stored && shopKey(stored) === shopKey(candidate) ? stored : candidate;
      return {album, want: hit};
    }
    const id = d.openCrateAlbum || d.socialOpenAlbum || d.openIdentifiedStory || d.albumId ||
      (button.id === "store-cover-actions" && state.selectedAlbumId);
    const album = id && ALBUMS[id];
    if (!album?.title) return;
    const current = button.id === "record-hero-cover" || button.id === "store-cover-actions" || d.openIdentifiedStory;
    return {album, want: current ? recordWantSource(album) : album};
  }

  function onShelf(album) {
    const release = shelfIdentity(album).release;
    return state.crateIds.some(id => id === album.id ||
      (release && ALBUMS[id] && shelfIdentity(ALBUMS[id]).release === release));
  }

  function showActions(button, point) {
    if (menu?.open || !button.isConnected) return;
    const record = getRecord(button);
    if (!record) return;
    const {album, want} = record;
    if (!album.id || Object.hasOwn(Object.prototype, album.id)) return;
    const wanted = shopping().wants.has(shopKey(want));
    const owned = onShelf(album);
    const dialog = document.createElement("dialog");
    if (!dialog.showModal) return;
    dialog.className = "sa-quick";
    dialog.setAttribute("aria-labelledby", "sa-quick-title");
    const action = (name, icon, label, disabled = false) =>
      `<button type="button" data-quick="${name}" ${disabled ? "disabled" : ""}>
        <i data-lucide="${icon}" aria-hidden="true"></i>${escapeHtml(label)}</button>`;
    dialog.innerHTML = `<div class="sa-quick-heading">
        <div><strong id="sa-quick-title">${escapeHtml(album.title)}</strong>
        <small>${escapeHtml([album.artist, album.year].filter(v => v && v !== "Unknown").join(" · "))}</small></div>
        <button type="button" aria-label="Close quick actions" data-quick="close">×</button></div>
      ${action("want", wanted ? "heart-off" : "heart", wanted ? "Remove from Wantlist" : "Want")}
      ${action("shelf", owned ? "check" : "plus", owned ? t("onShelf") : t("addToShelf"), owned)}
      ${action("share", "share-2", t("shareBtn"))}`;
    // Story and collection metadata can refresh the whole view mid-gesture.
    // Keep a live menu only while its account and view still match.
    const {username, activeTab, selectedAlbumId} = state;
    dialog.isCurrent = () => state.username === username && state.activeTab === activeTab &&
      (activeTab !== "story" || state.selectedAlbumId === selectedAlbumId);
    menu = dialog;
    dialog.addEventListener("close", () => {
      if (menu === dialog) menu = null;
      dialog.remove();
    }, {once: true});
    dialog.addEventListener("click", e => {
      if (e.target === dialog) { dialog.close(); return; }
      const key = e.target.closest("[data-quick]")?.dataset.quick;
      if (!key) return;
      dialog.close();
      if (key === "close" || !dialog.isCurrent()) return;
      if (key === "want") {
        if (shopping().wants.has(shopKey(want)) === wanted) toggleWant(want);
        return;
      }
      if (key === "shelf" && onShelf(album)) return;
      if (ALBUMS[album.id] && shopKey(ALBUMS[album.id]) !== shopKey(album)) {
        showToast("Open this record to confirm the pressing first.");
        return;
      }
      // Neither a preview nor a cancelled gesture writes to a shelf or opens a share.
      if (!Object.hasOwn(ALBUMS, album.id)) ALBUMS[album.id] = album;
      if (key === "shelf") toggleCrate(album.id);
      if (key === "share") openShareAlbumModal(album.id);
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    if (typeof lucide !== "undefined") lucide.createIcons({root: dialog});
    const rect = button.getBoundingClientRect();
    const x = point?.clientX || rect.left + rect.width / 2;
    const y = point?.clientY || rect.top + rect.height / 2;
    const clamp = (v, max) => Math.max(12, Math.min(v, max - 12));
    dialog.style.left = clamp(x - 36, window.innerWidth - dialog.offsetWidth) + "px";
    dialog.style.top = clamp(y + 12 + dialog.offsetHeight < window.innerHeight
      ? y + 12 : y - dialog.offsetHeight - 12, window.innerHeight - dialog.offsetHeight) + "px";
  }

  function cancel() {
    clearTimeout(press?.timer);
    press = null;
  }

  document.addEventListener("pointerdown", e => {
    cancel();
    eatRelease = false;
    if (!e.isPrimary || e.button !== 0 || menu?.open) return;
    const button = e.target.closest(targets);
    if (!button) return;
    press = {
      id: e.pointerId, x: e.clientX, y: e.clientY,
      timer: setTimeout(() => {
        press = null;
        showActions(button, e);
        eatRelease = !!menu?.open;
      }, 480)
    };
  }, true);
  document.addEventListener("pointermove", e => {
    if (press && (press.id !== e.pointerId || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10)) cancel();
  }, {capture: true, passive: true});
  for (const event of ["pointerup", "pointercancel", "dragstart", "scroll"]) {
    document.addEventListener(event, cancel, true);
  }
  window.addEventListener("blur", cancel);
  document.addEventListener("click", e => {
    if (eatRelease && e.detail) {
      eatRelease = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    } else if (e.target.closest("#store-cover-actions")) {
      showActions(e.target.closest("#store-cover-actions"), e);
    }
  }, true);
  document.addEventListener("contextmenu", e => {
    const button = e.target.closest(targets);
    if (!button) return;
    e.preventDefault();
    cancel();
    showActions(button, e);
    eatRelease = !!menu?.open;
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
    const button = e.target.closest(targets);
    if (!button) return;
    e.preventDefault();
    cancel();
    showActions(button);
  });

  // Refresh just the time badges. Rerendering Community would reset its horizontal scroll.
  function updateSpins() {
    clearTimeout(spinTimer);
    if (document.hidden) return;
    const badges = document.querySelectorAll("[data-spin-time]");
    if (!badges.length) return;
    const now = Date.now();
    let delay = 60000;
    for (const badge of badges) {
      const timestamp = Number(badge.dataset.spinTime);
      const age = now - timestamp;
      const markup = spinBadgeHtml(timestamp, now);
      if (badge.innerHTML !== markup) badge.innerHTML = markup;
      if (age <= LIVE_SPIN_MS) delay = Math.min(delay, LIVE_SPIN_MS - age + 1);
      else if (age < LIVE_SPIN_MS * 2) delay = Math.min(delay, LIVE_SPIN_MS * 2 - age);
    }
    spinTimer = setTimeout(updateSpins, delay);
  }

  function afterRender() {
    cancel();
    if (menu?.open && !menu.isCurrent()) menu.close();
    for (const button of document.querySelectorAll(targets)) {
      button.setAttribute("aria-keyshortcuts", "Shift+F10");
      if (!button.title) button.title = "Hold or right-click for quick actions";
    }
    updateSpins();
  }
  document.addEventListener("visibilitychange", updateSpins);
  window.egSocial = {afterRender, menuOpen: () => !!menu?.open};
  afterRender();
})();
