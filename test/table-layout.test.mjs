import test from "node:test"
import assert from "node:assert/strict"

import {fitNoteTableColumns, fitNoteTableWidths, uniqueNoteTable, measureNoteTableFit} from "@phil8-li/open-note-editor/table-layout"
const content={rows:[{cells:[{}, {props:{colspan:2}}]}]}
test("merged cells and nested tables use the actual content width",()=>{
  const table={id:"t",type:"table",content}
  assert.deepEqual(uniqueNoteTable([{type:"group",id:"g",children:[table]}],"t"),{columns:3})
  assert.equal(uniqueNoteTable([table,table],"t"),null)
  assert.deepEqual(fitNoteTableColumns(content,302),[100,100,100])
  const element={isConnected:true,clientWidth:322,ownerDocument:{defaultView:{
    getComputedStyle:()=>({paddingLeft:"10px",paddingRight:"10px"})
  }}}
  assert.deepEqual(measureNoteTableFit(element,content),{availableWidth:302,columnWidths:[100,100,100]})
})
test("invalid layout is rejected before editing",()=>{
  for(const args of [[0,300],[51,1600],[2,47],[1,2001],[2,NaN]]) assert.throws(()=>fitNoteTableWidths(...args))
  assert.throws(()=>fitNoteTableColumns({...content,columnWidths:[12]},300))
  assert.throws(()=>measureNoteTableFit(null,content))
})
