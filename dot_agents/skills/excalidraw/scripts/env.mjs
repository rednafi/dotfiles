// Shared setup state. Every dependency lives inside the skill directory:
// npm packages in node_modules, Chromium in .browsers, and the browser bundle
// in dist. Nothing is read from global installs or shared caches.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const browsers = join(root, ".browsers");
export const bundle = join(root, "dist/excalidraw.js");
export const stampFile = join(root, "dist/stamp.json");
export const MIN_NODE = 20;

// Set before Playwright loads, so it uses the Chromium in this directory.
process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;

export function checkNode() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE) {
    console.error(
      `Node ${MIN_NODE} or later is required. This is Node ${process.versions.node}.`,
    );
    process.exit(1);
  }
}

const version = (pkg) => {
  const file = join(root, "node_modules", pkg, "package.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).version : null;
};

// The stamp records what the bundle was built from. A change to any of these
// means setup has to run again.
export function expectedStamp() {
  const lock = readFileSync(join(root, "package-lock.json"));
  const page = readFileSync(join(root, "scripts/page.js"));
  return {
    excalidraw: version("@excalidraw/excalidraw"),
    playwright: version("playwright-chromium"),
    inputs: createHash("sha256").update(lock).update(page).digest("hex"),
  };
}

// Returns the reason setup is needed, or null when everything is in place.
export function setupNeeded() {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const [name, want] of Object.entries(pkg.dependencies)) {
    const have = version(name);
    if (have !== want) return `${name} ${want} is not installed`;
  }
  if (
    !existsSync(browsers) ||
    !readdirSync(browsers).some((d) => d.startsWith("chromium_headless_shell-"))
  )
    return "Chromium is not installed";
  if (!existsSync(bundle) || !existsSync(stampFile)) return "the browser bundle is missing";
  const have = JSON.parse(readFileSync(stampFile, "utf8"));
  const want = expectedStamp();
  if (Object.keys(want).some((k) => have[k] !== want[k]))
    return "the browser bundle is out of date";
  return null;
}
