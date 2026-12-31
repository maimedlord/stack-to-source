import { defineConfig } from 'vite'
export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react(?:-dom)?|scheduler)\//.test(id)) return 'react'
          if (id.includes('/node_modules/@lezer/')) return 'syntax'
        },
      },
    },
  },
})
