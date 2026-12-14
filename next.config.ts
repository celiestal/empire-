import type { NextConfig } from "next";

const config: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
  // Parsers that read binary files; keep them as plain Node modules on the server.
  serverExternalPackages: ["unpdf", "mammoth", "exceljs", "pg"],
  // The SQL migrations are read from disk at runtime.
  outputFileTracingIncludes: { "/**": ["./lib/db/migrations/**"] },
};

export default config;
