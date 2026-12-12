import type { NextConfig } from "next";

const mastraBaseUrl = process.env.MASTRA_BASE_URL ?? "http://localhost:4111";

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
  // Same-origin proxy to the persistent Mastra backend's voice routes only.
  // Mastra's /api (tools, agents) is deliberately not proxied.
  async rewrites() {
    return [{ source: "/voice-api/:path*", destination: `${mastraBaseUrl}/voice/:path*` }];
  },
};

export default nextConfig;
