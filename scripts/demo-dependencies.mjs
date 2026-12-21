import { createRequire } from "node:module"
import { dirname } from "node:path"

const require = createRequire(import.meta.url)
const blocknote = dirname(require.resolve("@blocknote/core"))

// Both BlockNote packages install the same Tiptap release beneath themselves.
// Resolve through core so the two halves use one ESM instance even unhoisted.
export const demoDependencies = {
  name: "demo-dependencies",
  setup(build) {
    build.onResolve({ filter: /^@tiptap\/core$/ }, ({ path, kind, resolveDir }) => {
      if (resolveDir !== blocknote) return build.resolve(path, { kind, resolveDir: blocknote })
    })

    // The pinned design-system release has no sideEffects metadata. In
    // particular the unused glass component imports JS from the React barrel.
    build.onResolve({ filter: /^@phil8-li\/open-design-system\/react(?:\/.*)?$/ }, ({ path }) => ({
      path: require.resolve(path), sideEffects: false,
    }))
    build.onResolve({ filter: /^simple-liquid-glass$/ }, async ({ path, kind, importer, resolveDir }) => {
      if (importer !== require.resolve("@phil8-li/open-design-system/react")) return
      return { ...await build.resolve(path, { kind, resolveDir }), sideEffects: false }
    })
  },
}
