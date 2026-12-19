import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The LibreBooking API runs on :8080. The proxy keeps the app and the API on one origin (no CORS).
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/Web/Services': 'http://localhost:8080' },
  },
})
