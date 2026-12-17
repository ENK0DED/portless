import type { NextConfig } from "next";

// Starting the fixture should leave the checkout unchanged.
const config: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
};
export default config;
