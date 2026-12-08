import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd());
  const hosted =
    mode === "hosted" ||
    process.env.CF_PAGES === "1" ||
    process.env.VERCEL === "1";
  if (command === "build" && hosted) {
    if (
      env.VITE_DATA_MODE !== "convex" ||
      !/^https:\/\/[a-z0-9-]+\.convex\.cloud\/?$/.test(
        env.VITE_CONVEX_URL ?? "",
      )
    )
      throw Error(
        "Hosted builds require VITE_DATA_MODE=convex and the selected HTTPS Convex deployment URL.",
      );
    const production =
      process.env.CF_PAGES_BRANCH === "main" ||
      process.env.VERCEL_ENV === "production";
    if (
      (production || env.VITE_PUBLIC_URL) &&
      !/^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(
        env.VITE_PUBLIC_URL ?? "",
      )
    )
      throw Error(
        "Set VITE_PUBLIC_URL to the public HTTPS origin without a path or trailing slash.",
      );
  }
  return { plugins: [react(), tailwindcss()], server: { host: true } };
});
