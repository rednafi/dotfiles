#!/usr/bin/env node
// Self-test: renders the example, which has to be clean, and a broken diagram,
// which has to report an overlap. Run from the skill directory: npm test
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./env.mjs";

const out = mkdtempSync(join(tmpdir(), "excalidraw-skill-"));
const render = (file) =>
  spawnSync(
    process.execPath,
    [join(root, "scripts/render.mjs"), join(root, file), "--out", out],
    {
      encoding: "utf8",
    },
  );

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${msg}`);
  if (!ok) failed = true;
};

const good = render("assets/example.json");
check(good.status === 0, `example renders with no issues (exit ${good.status})`);
if (good.status !== 0) console.log(good.stdout + good.stderr);
for (const ext of ["svg", "png", "excalidraw"])
  check(existsSync(join(out, `example.${ext}`)), `writes example.${ext}`);
const svg = existsSync(join(out, "example.svg"))
  ? readFileSync(join(out, "example.svg"), "utf8")
  : "";
check(svg.includes("@font-face") && svg.includes("font/woff2"), "the SVG embeds its fonts");
check(
  !good.stderr.includes("blocked a network request"),
  "the render makes no network requests",
);

const bad = render("assets/test/broken.json");
check(
  bad.status === 3 && bad.stdout.includes("shape-overlap"),
  `the broken diagram reports an overlap (exit ${bad.status})`,
);

rmSync(out, { recursive: true, force: true });
if (failed) process.exit(1);
console.log("all checks passed");
