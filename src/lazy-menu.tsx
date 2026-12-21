"use client"

import { lazyComponent } from "./lazy-component.tsx"

export const ColorSwatchGrid = /* @__PURE__ */ lazyComponent(() => import("./color-menu.tsx").then(m => m.ColorSwatchGrid))
