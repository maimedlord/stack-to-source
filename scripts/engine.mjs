// Share the exact browser analyzer with isolated Node workers. Never load
// dependencies, build tools or plugins from the repository being explored.
import { build } from 'vite'
await build({
  configFile: false,
  build: {
    ssr: 'engine/analyzer.ts',
    outDir: 'dist/engine',
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'analyzer.mjs' } },
  },
})
