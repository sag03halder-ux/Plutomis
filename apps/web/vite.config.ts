import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { brandInjectPlugin } from './src/plugins/brand-inject'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    brandInjectPlugin(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    proxy: {
      // Proxy /api/* → api-server (port 4000)
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
})
