import {
  BlockNoteSchema,
  createBlockSpec,
  createInlineContentSpec,
  createStyleSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core"

export const UNKNOWN_BLOCK_TYPE = "unknownBlock" as const
export const UNKNOWN_INLINE_TYPE = "unknownInline" as const
export const PRESERVED_PROPS_KEY = "preservedProps" as const
export const PRESERVED_STYLES_KEY = "preservedStyles" as const

export function extractPlaceholderType(payload: string): string {
  if (!payload) return "unknown"
  try {
    const parsed = JSON.parse(payload) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const raw = (parsed as Record<string, unknown>).type
      if (typeof raw === "string" && raw.trim()) {
        return raw.trim().slice(0, 64)
      }
    }
  } catch {
    // Ignore invalid JSON payloads and fall back to a generic label.
  }
  return "unknown"
}

/**
 * Builds the extended BlockNote schema carrying:
 * - `textAlignOverride` on aligned blocks (explicit Left vs note default Justify)
 * - `preservedProps` on every built-in block (including table's Tiptap node)
 * - `unknownBlock`, `unknownInline`, and `preservedStyles` for lossless unknown content.
 */
export function createNoteBlockSchema() {
  const blockSpecs: Record<string, any> = {} // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const [key, spec] of Object.entries(defaultBlockSpecs)) {
    const raw = spec as any // eslint-disable-line @typescript-eslint/no-explicit-any
    const hasAlignment = "textAlignment" in (raw.config?.propSchema ?? {})
    const propSchema = {
      ...raw.config?.propSchema,
      ...(hasAlignment ? { textAlignOverride: { default: false as const } } : {}),
      [PRESERVED_PROPS_KEY]: { default: "" },
    }
    if (key === "table" && raw.implementation?.node?.extend) {
      const preservedAttr = {
        default: "",
        parseHTML: (element: HTMLElement) =>
          element.getAttribute("data-preserved-props")
          ?? (element.parentElement?.getAttribute("data-content-type") === "table"
            ? element.parentElement.getAttribute("data-preserved-props")
            : null)
          ?? "",
        renderHTML: (attrs: Record<string, unknown>) =>
          attrs[PRESERVED_PROPS_KEY] ? { "data-preserved-props": String(attrs[PRESERVED_PROPS_KEY]) } : {},
      }
      const extendedNode = raw.implementation.node.extend({
        addAttributes() {
          return { ...this.parent?.(), [PRESERVED_PROPS_KEY]: preservedAttr }
        },
      })
      blockSpecs[key] = {
        ...raw,
        config: { ...raw.config, propSchema },
        implementation: { ...raw.implementation, node: extendedNode },
      }
    } else {
      blockSpecs[key] = {
        ...raw,
        config: { ...raw.config, propSchema },
      }
    }
  }

  const unknownBlockSpec = createBlockSpec(
    {
      type: UNKNOWN_BLOCK_TYPE,
      propSchema: {
        payload: { default: "" },
      },
      content: "none",
    },
    {
      render(block) {
        const dom = document.createElement("div")
        const kind = extractPlaceholderType(String(block.props.payload ?? ""))
        dom.className = "one-unknown-block"
        dom.setAttribute("role", "note")
        dom.setAttribute("contenteditable", "false")
        dom.setAttribute("data-unknown-type", kind)
        dom.textContent = `Unsupported block: ${kind}. It is kept as saved.`
        return { dom }
      },
    },
  )
  blockSpecs[UNKNOWN_BLOCK_TYPE] = typeof unknownBlockSpec === "function" ? unknownBlockSpec() : unknownBlockSpec

  const unknownInlineSpec = createInlineContentSpec(
    {
      type: UNKNOWN_INLINE_TYPE,
      propSchema: {
        payload: { default: "" },
      },
      content: "none",
    },
    {
      render(content) {
        const dom = document.createElement("span")
        const kind = extractPlaceholderType(String(content.props.payload ?? ""))
        dom.className = "one-unknown-inline"
        dom.setAttribute("role", "note")
        dom.setAttribute("contenteditable", "false")
        dom.setAttribute("data-unknown-type", kind)
        dom.textContent = `Unsupported item: ${kind}`
        return { dom }
      },
    },
  )

  const preservedStylesSpec = createStyleSpec(
    {
      type: PRESERVED_STYLES_KEY,
      propSchema: "string",
    },
    {
      render(value) {
        const dom = document.createElement("span")
        if (value) dom.setAttribute("data-preserved-styles", value)
        return { dom, contentDOM: dom }
      },
    },
  )

  const styleSpecs: Record<string, any> = { ...defaultStyleSpecs } // eslint-disable-line @typescript-eslint/no-explicit-any
  const codeSpec = styleSpecs.code
  if (codeSpec?.implementation?.mark?.extend) {
    // Allow preservedStyles alongside inline code while keeping code exclusive of all standard marks.
    const excludedMarks = [...Object.keys(defaultStyleSpecs), "link"].join(" ")
    styleSpecs.code = {
      ...codeSpec,
      implementation: {
        ...codeSpec.implementation,
        mark: codeSpec.implementation.mark.extend({ excludes: excludedMarks }),
      },
    }
  }
  styleSpecs[PRESERVED_STYLES_KEY] = preservedStylesSpec

  return BlockNoteSchema.create({
    blockSpecs: blockSpecs as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      [UNKNOWN_INLINE_TYPE]: unknownInlineSpec,
    } as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    styleSpecs: styleSpecs as any, // eslint-disable-line @typescript-eslint/no-explicit-any
  })
}
