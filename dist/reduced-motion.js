// src/reduced-motion.ts
function prefersReducedMotion(el) {
  try {
    const view = el?.ownerDocument?.defaultView ?? (typeof window === "undefined" ? null : window);
    return Boolean(view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}
export {
  prefersReducedMotion
};
