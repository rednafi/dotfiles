#!/usr/bin/env node
// Installs everything the skill needs inside the skill directory: the pinned
// npm packages, the headless Chromium build that matches Playwright, and the
// browser bundle of the official Excalidraw functions. Then runs the self-test.
// Run from the skill directory: npm run setup
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root, browsers, stampFile, checkNode, expectedStamp } from "./env.mjs";

checkNode();

const bin = (name) => join(root, "node_modules/.bin", name);
const run = (cmd, args) => {
  console.log(`> ${[cmd, ...args].join(" ")}`);
  execFileSync(cmd, args, { cwd: root, stdio: "inherit", env: process.env });
};

try {
  // npm ci installs exactly what package-lock.json lists.
  // Install scripts are off, so every npm version installs the same way. No
  // package needs them: esbuild ships its binary as a platform package, and
  // the next step installs Chromium.
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
  mkdirSync(browsers, { recursive: true });
  run(bin("playwright"), ["install", "--only-shell", "chromium"]);
  run(bin("esbuild"), [
    "scripts/page.js",
    "--bundle",
    "--format=iife",
    "--minify",
    "--outfile=dist/excalidraw.js",
    '--define:process.env.NODE_ENV="production"',
    "--loader:.css=empty",
    "--loader:.woff2=empty",
    "--log-level=warning",
  ]);
  writeFileSync(stampFile, JSON.stringify(expectedStamp(), null, 2) + "\n");
  run(process.execPath, ["scripts/test.mjs"]);
  console.log("setup done");
} catch (e) {
  console.error(`setup failed: ${e.message}`);
  console.error("Setup needs network access to download the packages and Chromium.");
  process.exit(1);
}
