import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { generateDistPackageJson } from "@blotch/vite-plugins";

/**
 * Ships deploy.env as dist/.env. Firebase reads param values only from a .env
 * in the functions source directory, which is dist (see firebase.json), and
 * a non-interactive deploy fails on any param without one, whatever its
 * default. The build empties dist, so the file has to come from the build.
 */
function deployEnv(): Plugin {
  return {
    name: "board-deploy-env",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: ".env",
        source: readFileSync(new URL("./deploy.env", import.meta.url), "utf8"),
      });
    },
  };
}

// Firebase Functions runtime deps must NOT be bundled — they resolve at deploy time
// from the generated dist/package.json.
const runtimeExternals = [
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  /^firebase-functions(\/.*)?$/,
  /^firebase-admin(\/.*)?$/,
  // Large CJS SDK — keep it out of the single inlined bundle; it installs at
  // deploy time from the generated dist/package.json (twilio is a runtime dep).
  /^twilio(\/.*)?$/,
  // The MCP SDK resolves its runtime shims through package export conditions
  // and pairs with zod at runtime; install both at deploy time rather than
  // inlining a second copy of either.
  /^@modelcontextprotocol\/server(\/.*)?$/,
  /^zod(\/.*)?$/,
];

export default defineConfig({
  plugins: [generateDistPackageJson(), deployEnv()],
  build: {
    target: "node22",
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: {
      entry: "src/index.ts",
      formats: ["cjs"],
      fileName: () => "index.js",
    },
    rollupOptions: {
      external: runtimeExternals,
      output: {
        exports: "named",
        inlineDynamicImports: true,
      },
    },
  },
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.spec.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.spec.ts", "src/index.ts", "src/testing/**"],
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 },
    },
  },
});
