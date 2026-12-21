"use client";

// src/lazy-menu.tsx
import { lazyComponent } from "./lazy-component.js";
var ColorSwatchGrid = /* @__PURE__ */ lazyComponent(() => import("./color-menu.js").then((m) => m.ColorSwatchGrid));
export {
  ColorSwatchGrid
};
