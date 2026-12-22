// Mirrors the Workspace Tour checklist sent by the app and reports clicks, keys and drags
// back to it. All behaviour lives in the app; this page only paints and forwards input.
(() => {
  const bridge = window.tourChecklistBridge;
  const root = document.getElementById("tour-overlay-root");
  if (!bridge || !root) return;

  let headKey = "";
  let rootAttributeNames = [];

  const applyHead = (head) => {
    if (!head || head.key === headKey) return;
    headKey = head.key;
    for (const node of document.head.querySelectorAll("[data-tour-overlay-head]")) node.remove();
    for (const href of head.stylesheets) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.dataset.tourOverlayHead = "";
      document.head.append(link);
    }
    for (const text of head.styles) {
      const style = document.createElement("style");
      style.textContent = text;
      style.dataset.tourOverlayHead = "";
      document.head.append(style);
    }
  };

  const applyRootAttributes = (attributes) => {
    if (!attributes) return;
    const html = document.documentElement;
    for (const name of rootAttributeNames) {
      if (!(name in attributes)) html.removeAttribute(name);
    }
    for (const [name, value] of Object.entries(attributes)) {
      if (html.getAttribute(name) !== value) html.setAttribute(name, value);
    }
    rootAttributeNames = Object.keys(attributes);
  };

  bridge.onContent((content) => {
    if (!content || typeof content !== "object") return;
    applyHead(content.head);
    applyRootAttributes(content.rootAttributes);
    if (typeof content.html === "string") {
      // The renderer sends new markup throughout a size animation. Retain the
      // scroll position and focus even when a completed task changes order.
      const scrollTop = root.querySelector(".tour-checklist-list")?.scrollTop ?? 0;
      const focused = document.activeElement;
      const hadFocus = root.contains(focused);
      const task = focused?.closest("[data-task]")?.dataset.task;
      const rowAction = focused?.closest(".tour-checklist-body")
        ? ".tour-checklist-body button"
        : ".tour-checklist-row-button";
      const end = focused?.matches(".tour-checklist-text-button");
      root.innerHTML = content.html;
      const list = root.querySelector(".tour-checklist-list");
      if (list) list.scrollTop = scrollTop;
      if (hadFocus) {
        const selector = task
          ? `[data-task="${CSS.escape(task)}"] ${rowAction}`
          : end
            ? ".tour-checklist-text-button"
            : null;
        const target = selector ? root.querySelector(selector) : null;
        const fallback = root.querySelector(".tour-checklist-icon-button, .tour-checklist-pill");
        (target && !target.closest("[inert]") ? target : fallback)?.focus({ preventScroll: true });
      }
    }
  });

  let press = null;
  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const control = event.target.closest("[data-tour-ref]");
    const handle = event.target.closest("[data-tour-drag]");
    const canDrag = Boolean(handle) && (!control || control.hasAttribute("data-tour-drag"));
    press = {
      id: event.pointerId,
      x: event.screenX,
      y: event.screenY,
      ref: control ? Number(control.getAttribute("data-tour-ref")) : null,
      canDrag,
      dragging: false,
    };
    if (canDrag) document.documentElement.setPointerCapture?.(event.pointerId);
  });
  document.addEventListener("pointermove", (event) => {
    if (!press || event.pointerId !== press.id || !press.canDrag) return;
    const dx = event.screenX - press.x;
    const dy = event.screenY - press.y;
    if (!press.dragging && Math.hypot(dx, dy) <= 5) return;
    press.dragging = true;
    bridge.emit({ type: "drag", phase: "move", dx, dy });
  });
  const release = (event, cancelled) => {
    if (!press || event.pointerId !== press.id) return;
    const current = press;
    press = null;
    if (current.dragging) {
      bridge.emit({
        type: "drag",
        phase: "end",
        dx: event.screenX - current.x,
        dy: event.screenY - current.y,
      });
    } else if (!cancelled && current.ref !== null && Number.isInteger(current.ref)) {
      bridge.emit({ type: "click", ref: current.ref });
    }
  };
  document.addEventListener("pointerup", (event) => release(event, false));
  document.addEventListener("pointercancel", (event) => release(event, true));
  // Pointer releases are already forwarded above. Keyboard and assistive
  // activation emit a click without a pointer sequence.
  document.addEventListener("click", (event) => {
    if (event.detail !== 0 || !(event.target instanceof Element)) return;
    const control = event.target.closest("[data-tour-ref]");
    if (control) bridge.emit({ type: "click", ref: Number(control.dataset.tourRef) });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") bridge.emit({ type: "key", key: "Escape" });
    if (
      event.altKey &&
      ["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft", "Home"].includes(event.key)
    ) {
      event.preventDefault();
      bridge.emit({ type: "key", key: event.key });
    }
  });
})();
