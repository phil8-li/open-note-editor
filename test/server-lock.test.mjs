import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

test("the voice server lock names only the public Python index", async () => {
  const lock = await readFile(new URL("../server/uv.lock", import.meta.url), "utf8")
  const hosts = new Set([...lock.matchAll(/https?:\/\/[^/"\s]+/g)].map(match => match[0]))
  const other = [...hosts].filter(host => host !== "https://pypi.org" && host !== "https://files.pythonhosted.org")
  assert.deepEqual(other, [],
    "server/uv.lock names another package index, so other machines cannot install from it. " +
      "Run `git restore server/uv.lock`, or lock again with `uv lock --default-index https://pypi.org/simple`.")
  assert.ok(lock.includes('registry = "https://pypi.org/simple"'))
})
