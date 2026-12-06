import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  transpilePackages: ["@relayops/shared"],
  async rewrites() {
    if (process.env.NODE_ENV !== "development") {
      return [];
    }

    return [
      {
        source: "/api/:path((?!auth(?:/|$)).*)",
        destination: "http://localhost:4000/api/:path",
      },
    ];
  },
};

export default nextConfig;
