import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  base: '/atelier/build/',
  publicDir: false,
  build: {
    outDir: 'public/atelier/build',
    manifest: 'manifest.json',
    rollupOptions: { input: ['resources/app.ts', 'resources/service.css'] },
  },
})
