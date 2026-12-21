"use client";

// src/format-tooltip.tsx
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@phil8-li/open-design-system/react";
import { jsx, jsxs } from "react/jsx-runtime";
function FormatTooltip({ children, label, defaultOpen }) {
  return /* @__PURE__ */ jsx(TooltipProvider, { children: /* @__PURE__ */ jsxs(Tooltip, { defaultOpen, children: [
    /* @__PURE__ */ jsx(TooltipTrigger, { asChild: true, children }),
    /* @__PURE__ */ jsx(TooltipContent, { children: label })
  ] }) });
}
export {
  FormatTooltip as default
};
