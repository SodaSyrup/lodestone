import { defineConfig } from "vite";

const port = process.env.LODESTONE_PORT ?? "4001";
const proxy = {
  "/api": `http://127.0.0.1:${port}`,
  "/events": { target: `ws://127.0.0.1:${port}`, ws: true },
};

export default defineConfig({
  server: { host: "127.0.0.1", proxy },
  preview: { host: "127.0.0.1", proxy },
});
