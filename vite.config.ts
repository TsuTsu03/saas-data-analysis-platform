import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import vercel from "./vercel.json" with { type: "json" };

export default defineConfig({
  plugins: [tailwindcss(), react()],
  // `npm run preview` sends the production headers, so the content security policy is tested before a deploy.
  preview: { headers: Object.fromEntries(vercel.headers[0].headers.map(({ key, value }) => [key, value])) },
});
