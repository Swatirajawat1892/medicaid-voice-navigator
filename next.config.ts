import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Mastra packages load native modules the Next bundler cannot bundle
  // (per https://mastra.ai/docs/frameworks/web-frameworks/next-js).
  serverExternalPackages: ["@mastra/*"],
  // AGENTS.md is the owner-approved engineering contract. Stop `next dev`
  // from appending its managed agent blocks to it (see DECISIONS.md).
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
