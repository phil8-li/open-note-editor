// src/inert-editor-shell.ts
var hasClassToken = (className, token) => className.split(/\s+/u).includes(token);
var joinClasses = (...parts) => parts.join(" ").replace(/\s+/gu, " ").trim();
function copyDataAttributes(from, to) {
  for (const attribute of Array.from(from?.attributes ?? [])) {
    if (attribute.name.startsWith("data-")) to.setAttribute(attribute.name, attribute.value);
  }
}
function rootBlockGroupOf(editorEl) {
  for (const child of Array.from(editorEl.children ?? [])) {
    if (hasClassToken(child.className, "bn-block-group")) return child;
  }
  return editorEl.querySelector?.(".bn-block-group") ?? null;
}
function buildInertEditorShell(ownerDocument, container, editorEl, classes) {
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
  if (!group.getAttribute("data-node-type")) group.setAttribute("data-node-type", "blockGroup");
  doc.appendChild(group);
  root.appendChild(doc);
  return { root, doc, group };
}
function editorShellsWithoutBlockGroup(scope) {
  return Array.from(scope.querySelectorAll(".bn-editor")).filter((el) => !el.querySelector(".bn-block-group"));
}
export {
  buildInertEditorShell,
  editorShellsWithoutBlockGroup
};
