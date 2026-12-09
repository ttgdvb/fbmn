import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingExcludes: {
    "*": [
      "./scripts/**",
      "./worker/**",
      "./tests/**",
      "./examples/**",
      "./.openai/**",
      "./vite.config.ts",
    ],
  },
};

export default nextConfig;
