import type { NextConfig } from "next";

const config: NextConfig = {
  // Every route touches Prisma, viem or @solana/web3.js, none of which run on
  // the edge runtime. Declaring it here rather than per-route means a new API
  // route cannot accidentally opt into an environment its dependencies do not
  // support and fail only once deployed.
  serverExternalPackages: ["@prisma/client", ".prisma/client"],

  typescript: {
    // A type error should fail the build. The worker and the app share `lib/`,
    // so a break here is a break in the money path.
    ignoreBuildErrors: false,
  },

  /*
   * `lib/` is imported by BOTH the Next app and a plain Node worker. Node's ESM
   * resolver requires the file extension in relative imports, and TypeScript's
   * convention for that is to write `./env.js` for a file called `env.ts`.
   * Bundlers do not assume that mapping, so it has to be declared — once here
   * for webpack and once below for Turbopack.
   *
   * The alternative would be dropping the extensions, which builds fine here
   * and then fails the moment `npm run worker` starts. Shared code has to
   * satisfy the stricter of the two loaders.
   */
  webpack(config) {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".tsx", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    return config;
  },

  turbopack: {
    resolveExtensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"],
  },
};

export default config;
