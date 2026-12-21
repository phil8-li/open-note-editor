/** True when `prefers-reduced-motion: reduce` matches (false during SSR). */
export function prefersReducedMotion(el?: Element | null): boolean {
  try {
    const view = el?.ownerDocument?.defaultView ?? (typeof window === "undefined" ? null : window)
    return Boolean(view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches)
  } catch {
    return false
  }
}
