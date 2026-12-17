import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The shared package is TypeScript source inside the workspace.
  transpilePackages: ['resume-helper-shared'],
  // Native/Node-only packages stay on the server side.
  serverExternalPackages: ['postgres', 'docx', 'handlebars'],
  poweredByHeader: false,
  // Lets a check build run while `next dev` uses .next
  distDir: process.env.NEXT_DIST_DIR || '.next'
};

export default nextConfig;
