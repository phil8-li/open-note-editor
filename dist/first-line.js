// src/first-line.ts
var DEFAULT_SIDE_OFFSET = 6;
var DEFAULT_TABLE_EXTRA_OFFSET = 24;
var DEFAULT_FALLBACK_LINE_RATIO = 1.25;
var DEFAULT_MEDIA_TOP_OFFSET = 12;
var DEFAULT_MENU_HEIGHT = 24;
function resolveStyle(el) {
  const view = el.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return null;
  return view.getComputedStyle(el);
}
function readCssPx(el, token, fallback) {
  return cssPx(el ? resolveStyle(el) : null, token, fallback);
}
function cssPx(style, token, fallback) {
  const raw = style?.getPropertyValue(token).trim();
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function readSideMenuOffsets(el) {
  const style = el ? resolveStyle(el) : null;
  return {
    rtl: style?.direction === "rtl",
    baseOffset: cssPx(style, "--one-side-offset", DEFAULT_SIDE_OFFSET),
    tableExtraOffset: cssPx(style, "--one-side-table-offset", DEFAULT_TABLE_EXTRA_OFFSET)
  };
}
function hasLineBox(rect, cs) {
  if (rect.height <= 0 || !cs?.lineHeight?.endsWith("px")) return false;
  const height = Number.parseFloat(cs.lineHeight);
  return Number.isFinite(height) && height > 0;
}
function resolveLineHeight(el, cs, fallbackHeight) {
  if (cs) {
    const parsed = Number.parseFloat(cs.lineHeight);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
    const fontSize = Number.parseFloat(cs.fontSize);
    if (Number.isFinite(fontSize) && fontSize > 0) {
      return fallbackHeight && fallbackHeight > 0 ? fallbackHeight : fontSize * DEFAULT_FALLBACK_LINE_RATIO;
    }
  }
  return fallbackHeight && fallbackHeight > 0 ? fallbackHeight : el.getBoundingClientRect().height;
}
function firstInlineClientRect(el) {
  const doc = el.ownerDocument;
  if (!doc || typeof doc.createRange !== "function") return null;
  const range = doc.createRange();
  range.selectNodeContents(el);
  for (const rect of Array.from(range.getClientRects())) {
    if (rect.width > 0.5 && rect.height > 0.5) return rect;
  }
  return null;
}
function ownBlockContent(blockEl) {
  if (blockEl.classList.contains("bn-block-content")) return blockEl;
  for (const child of Array.from(blockEl.children)) {
    if (child.classList.contains("bn-block-content")) return child;
    if (!child.classList.contains("bn-block-group")) {
      const nested = child.querySelector(".bn-block-content");
      if (nested) return nested;
    }
  }
  return blockEl.querySelector(".bn-block-content");
}
function measureFirstLine(blockEl) {
  const contentEl = ownBlockContent(blockEl) ?? blockEl;
  const contentType = contentEl.getAttribute("data-content-type");
  if (contentType === "codeBlock") {
    const pre = contentEl.querySelector("pre");
    if (pre) {
      const rect2 = pre.getBoundingClientRect();
      const cs = resolveStyle(pre);
      const borderTop = cs ? Number.parseFloat(cs.borderTopWidth) || 0 : 0;
      const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0;
      const firstRect = hasLineBox(rect2, cs) ? null : firstInlineClientRect(pre.querySelector("code") ?? pre);
      const height = resolveLineHeight(pre, cs, firstRect?.height);
      return { top: rect2.top + borderTop + padTop, height };
    }
  }
  if (contentType === "table") {
    const row = contentEl.querySelector("tr") ?? contentEl.querySelector("td, th");
    if (row) {
      const rect2 = row.getBoundingClientRect();
      if (rect2.height > 0) return { top: rect2.top, height: rect2.height };
    }
  }
  const isMedia = contentEl.hasAttribute("data-file-block") || contentType === "image" || contentType === "video" || contentType === "audio" || contentType === "file";
  if (isMedia) {
    const row = contentEl.querySelector(".bn-add-file-button, .bn-file-name-with-icon");
    if (row) {
      const rect3 = row.getBoundingClientRect();
      if (rect3.height > 0) return { top: rect3.top, height: rect3.height };
    }
    const caption = contentEl.querySelector(".bn-file-caption");
    if (caption) {
      const rect3 = caption.getBoundingClientRect();
      if (rect3.height > 0) return { top: rect3.top, height: rect3.height };
    }
    const mediaBox = contentEl.querySelector(".bn-file-block-content-wrapper") ?? contentEl;
    const rect2 = mediaBox.getBoundingClientRect();
    return { top: rect2.top + DEFAULT_MEDIA_TOP_OFFSET, height: 0 };
  }
  const inlineEl = contentEl.querySelector(".bn-inline-content");
  if (inlineEl) {
    const cs = resolveStyle(inlineEl);
    const rect2 = inlineEl.getBoundingClientRect();
    const borderTop = cs ? Number.parseFloat(cs.borderTopWidth) || 0 : 0;
    const padTop = cs ? Number.parseFloat(cs.paddingTop) || 0 : 0;
    const firstRect = hasLineBox(rect2, cs) ? null : firstInlineClientRect(inlineEl);
    const height = resolveLineHeight(inlineEl, cs, firstRect?.height);
    const top = rect2.height > 0 ? rect2.top + borderTop + padTop : firstRect?.top ?? rect2.top;
    return { top, height };
  }
  const target = contentEl.querySelector("hr") ?? contentEl;
  const rect = target.getBoundingClientRect();
  return { top: rect.top, height: rect.height };
}
function computeSideMenuOffset(options) {
  const { blockEl, menuHeight } = options;
  const contentEl = ownBlockContent(blockEl);
  const isTable = contentEl?.getAttribute("data-content-type") === "table";
  let { baseOffset, tableExtraOffset } = options;
  if (baseOffset === void 0 || tableExtraOffset === void 0) {
    const offsets = readSideMenuOffsets(blockEl.closest?.(".one-editor") ?? null);
    baseOffset ??= offsets.baseOffset;
    tableExtraOffset ??= offsets.tableExtraOffset;
  }
  const mainAxis = baseOffset + (isTable ? tableExtraOffset : 0);
  const blockRect = options.blockRect ?? blockEl.getBoundingClientRect();
  const firstLine = measureFirstLine(contentEl ?? blockEl);
  const crossAxis = firstLine ? firstLine.top + firstLine.height / 2 - blockRect.top - menuHeight / 2 : 0;
  return { mainAxis, crossAxis };
}
function resolveReferenceElement(reference) {
  if (!reference || typeof reference !== "object") return null;
  if ("getBoundingClientRect" in reference && "contextElement" in reference) {
    const ctx = reference.contextElement;
    return ctx instanceof Element ? ctx : null;
  }
  return reference instanceof Element ? reference : null;
}
function createFirstLineMiddleware() {
  return {
    name: "oneFirstLine",
    fn(state) {
      const refEl = resolveReferenceElement(state.elements.reference);
      if (!refEl) return { x: state.x, y: state.y };
      const contentEl = ownBlockContent(refEl);
      const isTable = contentEl?.getAttribute("data-content-type") === "table";
      const menuHeight = state.rects.floating.height || state.elements.floating?.getBoundingClientRect().height || DEFAULT_MENU_HEIGHT;
      const refRect = state.fixedRect ?? refEl.getBoundingClientRect();
      const { mainAxis, crossAxis } = computeSideMenuOffset({
        blockEl: refEl,
        menuHeight,
        blockRect: refRect,
        ...state.offsets
      });
      const isRight = state.placement.startsWith("right");
      let nextX = state.x + (isRight ? mainAxis : -mainAxis);
      const win = refEl.ownerDocument?.defaultView;
      const winW = win && typeof win.innerWidth === "number" ? win.innerWidth : 0;
      if (winW > 0) {
        const floatingEl = state.elements.floating;
        const isFixed = state.fixedRect !== void 0 || floatingEl && resolveStyle(floatingEl)?.position === "fixed";
        const originLeft = isFixed ? 0 : refRect.left - state.rects.reference.x;
        const initialW = state.rects.floating.width || floatingEl?.getBoundingClientRect().width || 0;
        let floatingW = initialW;
        if (!isRight && floatingEl) {
          const sideMenuEl = floatingEl.matches?.(".bn-side-menu, .one-side-menu") ? floatingEl : floatingEl.querySelector(".bn-side-menu, .one-side-menu");
          if (sideMenuEl) {
            const wasCompact = sideMenuEl.getAttribute("data-compact") === "true";
            const fullW = wasCompact ? 42 : Math.max(initialW, 42);
            const needsCompact = refRect.left - 4 < fullW + mainAxis + (isTable ? 12 : 0);
            if (needsCompact && !wasCompact) {
              sideMenuEl.setAttribute("data-compact", "true");
              if (sideMenuEl !== floatingEl) floatingEl.setAttribute("data-compact", "true");
              floatingW = floatingEl.getBoundingClientRect().width || 20;
              nextX += initialW - floatingW;
            } else if (!needsCompact && wasCompact) {
              sideMenuEl.removeAttribute("data-compact");
              if (sideMenuEl !== floatingEl) floatingEl.removeAttribute("data-compact");
              floatingW = floatingEl.getBoundingClientRect().width || fullW;
              nextX += initialW - floatingW;
            }
          }
        }
        const minX = 4 - originLeft;
        const maxX = Math.max(minX, winW - floatingW - 4 - originLeft);
        nextX = Math.max(minX, Math.min(nextX, maxX));
      }
      return {
        x: nextX,
        y: state.y + crossAxis
      };
    }
  };
}
export {
  computeSideMenuOffset,
  createFirstLineMiddleware,
  measureFirstLine,
  ownBlockContent,
  readCssPx,
  readSideMenuOffsets
};
