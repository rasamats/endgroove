(() => {
  const motion = matchMedia("(prefers-reduced-motion: no-preference)");
  // Loading a cover can happen long after a shelf render (native lazy loading).
  // Keep only URLs here, never detached DOM nodes or full-resolution data URLs.
  const seen = new Set();
  const cover = ".sa-jacket img, .sa-thumb img, .sa-record-cover img, .manual-hit-btn img, .crate-sleeve-card img, [data-friend-album-card] img, .hot-spin-card img";
  document.addEventListener("error", ({target}) => {
    if (!(target instanceof HTMLImageElement) || !target.matches(cover + ", .eg-mini-album img, .eg-jacket-wash")) return;
    if (target.src !== VINYL_FALLBACK_SVG) target.src = VINYL_FALLBACK_SVG;
  }, true);
  document.addEventListener("load", ({ target }) => {
    if (!(target instanceof HTMLImageElement) || !target.matches(cover) || !target.isConnected) return;
    const source = target.currentSrc || target.src;
    if (!source || source.startsWith("data:") || seen.has(source)) return;
    if (seen.size >= 4096) seen.delete(seen.values().next().value);
    seen.add(source);
    if (motion.matches) target.animate?.([{opacity: 0}, {opacity: 1}], { duration: 230, easing: "ease-out" });
  }, true);

  // Animate only changed digits. Keep the actual text in the status region,
  // so assistive technology reads one amount even while the digits turn.
  function rollValue(node, previous = "") {
    const text = node.textContent;
    if (!text || text === previous) return;
    const part = text.match(/[0-9.]+/);
    if (!part) return;
    const number = part[0];
    const prior = (previous.match(/[0-9.]+/)?.[0] || "").padStart(number.length, "0");
    const display = document.createElement("span");
    display.className = "sa-roll";
    display.setAttribute("aria-hidden", "true");
    for (let i = 0; i < number.length; i++) {
      const digit = number[i], from = prior[prior.length - number.length + i];
      if (digit === "." || digit === from) {
        display.append(digit);
        continue;
      }
      const cell = document.createElement("span");
      const reel = document.createElement("span");
      reel.dataset.from = from === "." ? "0" : from;
      reel.textContent = digit;
      cell.append(reel);
      display.append(cell);
    }
    const spoken = document.createElement("span");
    spoken.className = "sr-only";
    spoken.textContent = text;
    const visual = document.createElement("span");
    visual.setAttribute("aria-hidden", "true");
    visual.append(text.slice(0,part.index), display, text.slice(part.index + number.length));
    node.replaceChildren(spoken, visual);
  }

  function refreshPrices(target, html) {
    const fields = [".sa-rec-limit", "[data-price-percent]", ".sa-rec-number:last-of-type strong"];
    const before = fields.map(selector => {
      const value = target.querySelector(selector);
      return value?.querySelector(".sr-only")?.textContent ?? value?.textContent;
    });
    target.innerHTML = html;
    if (!motion.matches) return;
    fields.forEach((selector, index) => {
      const value = target.querySelector(selector);
      if (value) rollValue(value, before[index]);
    });
  }
  window.egDiscovery = { refreshPrices };
})();
