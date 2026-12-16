/**
 * Inert copies of BlockNote's container + editor shell, used by the scoped format transition and
 * the voice landing overlay so cloned blocks keep the live editor's exact typography.
 *
 * BlockNote's side menu listens to `mousemove` on the whole document. On every move it walks
 * EVERY `.bn-editor` in the document and measures `querySelector(".bn-block-group")` inside it.
 * A typography shell that copies the `.bn-editor` classes but holds its cloned blocks directly
 * makes that lookup return null, so every pointer move during the overlay threw a TypeError.
 *
 * Every shell built here therefore nests the cloned blocks in a `.bn-block-group` child, the same
 * `editor > blockGroup > blockOuter` structure the live editor has. That keeps BlockNote's global
 * handlers safe and lets BlockNote's own nesting rules (`.bn-block-group .bn-block-group`) indent
 * nested children inside a clone exactly as they are indented live.
 */
const hasClassToken = (className, token) => className.split(/\s+/u).includes(token);
const joinClasses = (...parts) => parts.join(" ").replace(/\s+/gu, " ").trim();
function copyDataAttributes(from, to) {
    for (const attribute of Array.from(from?.attributes ?? [])) {
        if (attribute.name.startsWith("data-"))
            to.setAttribute(attribute.name, attribute.value);
    }
}
/** The live editor's top-level block group (its first `.bn-block-group` child), if any. */
function rootBlockGroupOf(editorEl) {
    for (const child of Array.from(editorEl.children ?? [])) {
        if (hasClassToken(child.className, "bn-block-group"))
            return child;
    }
    return editorEl.querySelector?.(".bn-block-group") ?? null;
}
/**
 * Builds `root > doc > group`: copies of the live container and editor that carry their classes
 * (minus focus state) and `data-*` attributes, with a `.bn-block-group` that holds the clones.
 */
export function buildInertEditorShell(ownerDocument, container, editorEl, classes) {
    const root = ownerDocument.createElement("div");
    root.className = joinClasses(container?.className || "bn-container bn-root", classes.root);
    copyDataAttributes(container, root);
    const doc = ownerDocument.createElement("div");
    doc.className = joinClasses(editorEl.className.replace(/\bProseMirror-focused\b/gu, ""), classes.doc);
    const liveGroup = rootBlockGroupOf(editorEl);
    const group = ownerDocument.createElement("div");
    const groupClass = liveGroup?.className || "bn-block-group";
    group.className = joinClasses(hasClassToken(groupClass, "bn-block-group") ? groupClass : `bn-block-group ${groupClass}`, classes.group);
    copyDataAttributes(liveGroup, group);
    if (!group.getAttribute("data-node-type"))
        group.setAttribute("data-node-type", "blockGroup");
    doc.appendChild(group);
    root.appendChild(doc);
    return { root, doc, group };
}
/**
 * Every `.bn-editor` under `scope` that has no `.bn-block-group` descendant. BlockNote's
 * document-wide side menu throws on each pointer move while one of these is in the document.
 */
export function editorShellsWithoutBlockGroup(scope) {
    return Array.from(scope.querySelectorAll(".bn-editor")).filter(el => !el.querySelector(".bn-block-group"));
}
