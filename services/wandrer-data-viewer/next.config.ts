import type { NextConfig } from 'next';
import path from 'node:path';

export default {
  reactStrictMode: true,
  reactCompiler: true,
  agentRules: false,
  experimental: { agentUpgrade: false },
  logging: { browserToTerminal: false },

  sassOptions: {
    implementation: 'sass-embedded',
    loadPaths: [
      path.join(__dirname, 'src/'),
      path.join(__dirname, 'node_modules/'),
    ],
  },
} satisfies NextConfig;
