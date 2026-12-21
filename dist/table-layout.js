// src/table-layout.ts
var NOTE_TABLE_COLUMN_MIN_WIDTH = 24;
var NOTE_TABLE_COLUMN_MAX_WIDTH = 2e3;
var NOTE_TABLE_COLUMN_LIMIT = 50;
function noteTableColumnCount(content) {
  const columns = content.rows[0]?.cells.reduce((total, cell) => {
    const span = cell && typeof cell === "object" && !Array.isArray(cell) ? cell.props?.colspan ?? 1 : 1;
    if (!Number.isSafeInteger(span) || Number(span) < 1) throw new Error("This table size is unavailable. Reopen the note and try again.");
    return total + Number(span);
  }, 0) ?? 0;
  if (!columns || columns > NOTE_TABLE_COLUMN_LIMIT || content.columnWidths?.length && content.columnWidths.length !== columns)
    throw new Error("This table size is unavailable. Reopen the note and try again.");
  return columns;
}
function fitNoteTableColumns(content, availableWidth) {
  const columns = noteTableColumnCount(content);
  return fitNoteTableWidths(columns, availableWidth);
}
function fitNoteTableWidths(columns, availableWidth) {
  if (!Number.isSafeInteger(columns) || columns < 1 || columns > NOTE_TABLE_COLUMN_LIMIT)
    throw new Error("This table size is unavailable. Reopen the note and try again.");
  if (!Number.isFinite(availableWidth) || availableWidth <= 0)
    throw new Error("This page size is unavailable. Reopen the note and try again.");
  const width = Math.floor(availableWidth / columns);
  if (width < NOTE_TABLE_COLUMN_MIN_WIDTH)
    throw new Error("This page is too narrow for the table. Widen the page or use fewer columns.");
  if (width > NOTE_TABLE_COLUMN_MAX_WIDTH)
    throw new Error("This page is too wide for the table. Narrow the page or add columns.");
  return Array.from({ length: columns }, () => width);
}
function uniqueNoteTable(blocks, blockId) {
  const matches = [];
  const visit = (values) => {
    for (const block of values) {
      if (block.id === blockId) matches.push(block);
      if (block.children) visit(block.children);
    }
  };
  visit(blocks);
  return matches.length === 1 && matches[0].type === "table" ? { columns: noteTableColumnCount(matches[0].content) } : null;
}
function measureNoteTableFit(element, content) {
  const view = element?.ownerDocument.defaultView;
  if (!element?.isConnected || !view)
    throw new Error("This page size is unavailable. Reopen the note and try again.");
  const style = view.getComputedStyle(element);
  const availableWidth = element.clientWidth - Number.parseFloat(style.paddingLeft || "0") - Number.parseFloat(style.paddingRight || "0");
  return { availableWidth, columnWidths: fitNoteTableColumns(content, availableWidth) };
}
export {
  NOTE_TABLE_COLUMN_LIMIT,
  NOTE_TABLE_COLUMN_MAX_WIDTH,
  NOTE_TABLE_COLUMN_MIN_WIDTH,
  fitNoteTableColumns,
  fitNoteTableWidths,
  measureNoteTableFit,
  noteTableColumnCount,
  uniqueNoteTable
};
