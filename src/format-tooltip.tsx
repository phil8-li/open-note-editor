"use client"

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@phil8-li/open-design-system/react"
import type { ReactElement } from "react"

export default function FormatTooltip({ children, label, defaultOpen }: {
  children: ReactElement
  label: string
  defaultOpen: boolean
}) {
  return <TooltipProvider>
    <Tooltip defaultOpen={defaultOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
}
