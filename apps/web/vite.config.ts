import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // host: true exposes the app on the local network so phones/tablets on the same Wi-Fi can join.
  server: { port: 5173, host: true, proxy: { '/api': { target: 'http://127.0.0.1:4000', ws: true } } },
  preview: { port: 4173, host: true, proxy: { '/api': { target: 'http://127.0.0.1:4000', ws: true } } },
});
