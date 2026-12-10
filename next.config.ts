import type { NextConfig } from "next";
const config: NextConfig = {
  poweredByHeader: false,
  agentRules: false,
  experimental: { proxyTimeout: 70000, proxyClientMaxBodySize: "11mb" },
  devIndicators: false,
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:4001/api/:path*",
      },
    ];
  },
};
export default config;
