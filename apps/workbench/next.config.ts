import type { NextConfig } from "next";

const config: NextConfig = {
  output: "export",
  agentRules: false,
  experimental: { agentUpgrade: false },
  trailingSlash: true,
  images: { unoptimized: true },
  devIndicators: false,
  poweredByHeader: false,
};

export default config;
