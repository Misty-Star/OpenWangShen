import { build } from "esbuild";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

await build({
  entryPoints: ["src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  packages: "external",
  outfile: "dist/main.mjs",
});

const entry = `#!/usr/bin/env node
const requiredMajor = Number(process.env.WANGSHEN_MIN_NODE_MAJOR || 24);
const major = Number(process.versions.node.split(".")[0]);
if (!Number.isFinite(major) || major < requiredMajor) {
  console.error(
    JSON.stringify({
      error: \`OpenWangShen 需要 Node.js >= \${requiredMajor}.0.0（当前版本 \${process.version}），请先升级 Node.js（例如运行 nvm install 24）\`,
    }),
  );
  process.exit(1);
}
await import("./main.mjs");
`;

writeFileSync("dist/cli.mjs", entry, { mode: 0o755 });
chmodSync("dist/cli.mjs", 0o755);
console.log("Built dist/cli.mjs + dist/main.mjs");
