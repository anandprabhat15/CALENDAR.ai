import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const target = process.env.API_TARGET ?? "http://localhost:3001";

// In dev, forward /api to the Express server so the browser sees one origin, as in production.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": target,
    },
  },
});
