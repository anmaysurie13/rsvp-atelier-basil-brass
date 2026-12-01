import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["exceljs", "pg"],
  poweredByHeader: false,
  outputFileTracingIncludes: { "/**": ["./migrations/**"] },
};

export default nextConfig;
