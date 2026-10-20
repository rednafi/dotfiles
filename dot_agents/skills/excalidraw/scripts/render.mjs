#!/usr/bin/env node
// Renders an Excalidraw skeleton file with the official @excalidraw/excalidraw
// functions in headless Chromium, then checks the layout.
//
// Usage: node scripts/render.mjs <diagram.json|diagram.excalidraw> [--style <style.json>] [--out <dir>]
//
// A .json input holds skeleton elements. The script writes <name>.excalidraw,
// <name>.svg, and <name>.png next to it (or into --out). A .excalidraw input is
// a scene edited in Excalidraw. The script checks it and writes only the SVG
// and PNG, so the hand edits stay. Prints the layout issues. Exit code 0 means no issues,
// 3 means issues were found, 1 means the render failed.
import { root, bundle, checkNode, setupNeeded } from "./env.mjs";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, basename, extname, join, resolve } from "node:path";

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

checkNode();

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return null;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const stylePath = flag("--style") ?? join(root, "style.json");
const outDir = flag("--out");
const input = args[0];
if (!input) {
  console.error(
    "usage: node scripts/render.mjs <diagram.json|diagram.excalidraw> [--style <style.json>] [--out <dir>]",
  );
  process.exit(1);
}

// Run setup once when anything is missing or out of date. Its output goes to
// stderr, so stdout keeps only the render report.
// A lock directory keeps two renders from running setup at the same time.
const lock = join(root, ".setup.lock");
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let ranSetup = false;
for (let reason = setupNeeded(), waited = 0; reason; reason = setupNeeded()) {
  if (ranSetup) fail(`Setup ran, but ${reason}. Run \`npm run setup\` in ${root}.`);
  try {
    mkdirSync(lock);
  } catch {
    if (waited++ > 600)
      fail(`Another setup holds ${lock}. Remove it if no setup is running.`);
    sleep(1000);
    continue;
  }
  console.error(`Running setup, because ${reason}.`);
  let ok = false;
  try {
    execFileSync(process.execPath, [join(root, "scripts/setup.mjs")], {
      cwd: root,
      stdio: ["ignore", 2, 2],
    });
    ok = true;
  } catch {}
  rmSync(lock, { recursive: true, force: true });
  if (!ok) fail(`Setup failed. Run \`npm run setup\` in ${root} and read its output.`);
  ranSetup = true;
}

const readJSON = (file, what) => {
  if (!existsSync(file)) fail(`${what} not found: ${file}`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail(`${what} is not valid JSON: ${file}: ${e.message}`);
  }
};

// A .json input is an array of skeleton elements or { style, elements }.
// A .excalidraw input is a full scene.
const raw = readJSON(input, "diagram");
const isScene = extname(input) === ".excalidraw";
const spec = isScene
  ? { scene: true, elements: (raw.elements ?? []).filter((e) => !e.isDeleted) }
  : Array.isArray(raw)
    ? { elements: raw }
    : raw;
if (!Array.isArray(spec.elements) || !spec.elements.length)
  fail(`${input} has no elements. Write an array, or an object with an "elements" array.`);
const seen = new Set();
for (const [i, el] of spec.elements.entries()) {
  if (!el || typeof el.type !== "string") fail(`element ${i} has no "type".`);
  if (el.id && seen.has(el.id)) fail(`element id "${el.id}" is used more than once.`);
  if (el.id) seen.add(el.id);
}
const base = readJSON(stylePath, "style");
const style = {
  ...base,
  ...spec.style,
  defaults: { ...base.defaults, ...spec.style?.defaults },
  colors: { ...base.colors, ...spec.style?.colors },
  lint: { ...base.lint, ...spec.style?.lint },
};

const name = basename(input, extname(input));
const dir = outDir ? resolve(outDir) : dirname(resolve(input));
mkdirSync(dir, { recursive: true });

// Serve the bundle and the official font files over HTTP, because the
// browser can't fetch fonts from file:// URLs.
const assets = join(root, "node_modules/@excalidraw/excalidraw/dist/prod");
const types = {
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".html": "text/html",
  ".css": "text/css",
  ".json": "application/json",
};
const server = createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file;
  if (url === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end('<!doctype html><meta charset="utf-8"><body style="margin:0"></body>');
  }
  if (url === "/excalidraw.js") file = bundle;
  else if (url.startsWith("/assets/")) file = join(assets, url.slice("/assets/".length));
  if (!file || !file.startsWith(root) || !existsSync(file)) {
    res.writeHead(404);
    return res.end();
  }
  res.writeHead(200, {
    "content-type": types[extname(file)] ?? "application/octet-stream",
  });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = await import("playwright-chromium");
let browser;
try {
  browser = await chromium.launch();
} catch (e) {
  server.close();
  fail(`Chromium didn't start. Run \`npm run setup\` in ${root}.\n${e.message}`);
}

// Stop a stuck render instead of hanging the caller.
const timer = setTimeout(() => {
  console.error("The render took longer than 60s and was stopped.");
  process.exit(1);
}, 60_000);

let code = 0;
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // Everything comes from the local server. Block other requests, so a render
  // never depends on the network.
  const blocked = new Set();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith("data:")) return route.continue();
    blocked.add(url);
    return route.abort();
  });
  await page.goto(origin + "/");
  await page.evaluate((o) => {
    window.EXCALIDRAW_ASSET_PATH = o + "/assets/";
  }, origin);
  await page.addScriptTag({ url: origin + "/excalidraw.js" });

  const result = await page.evaluate(
    async ({ spec, style }) => {
      const {
        convertToExcalidrawElements,
        exportToSvg,
        serializeAsJSON,
        FONT_FAMILY,
        loadFonts,
      } = window.X;
      const issues = [];
      const colorKeys = ["strokeColor", "backgroundColor"];
      const isLiteral = (c) => c === "transparent" || /^#[0-9a-f]{3,8}$/i.test(c);

      // Map color names and font names to the values Excalidraw expects.
      const fix = (el, where) => {
        for (const k of colorKeys) {
          const c = el[k];
          if (c == null) continue;
          if (style.colors[c]) el[k] = style.colors[c];
          else if (!isLiteral(c)) {
            issues.push({
              kind: "color",
              id: where,
              msg: `unknown color "${c}". Use a name from style.json.`,
            });
            el[k] = style.colors.ink ?? "#1e1e1e";
          }
        }
        if (typeof el.fontFamily === "string") {
          const f = FONT_FAMILY[el.fontFamily];
          if (!f)
            issues.push({
              kind: "font",
              id: where,
              msg: `unknown font "${el.fontFamily}"`,
            });
          el.fontFamily = f ?? FONT_FAMILY.Excalifont;
        }
      };

      const d = style.defaults;
      const prepped = spec.scene
        ? spec.elements
        : spec.elements.map((src, i) => {
            const el = structuredClone(src);
            const id = el.id ?? `#${i}`;
            const textual = el.type === "text";
            for (const k of ["strokeColor", "strokeWidth", "roughness"])
              if (el[k] === undefined && d[k] !== undefined) el[k] = d[k];
            if (!textual) {
              for (const k of ["backgroundColor", "fillStyle"])
                if (el[k] === undefined && d[k] !== undefined) el[k] = d[k];
            }
            if (textual) {
              if (el.fontFamily === undefined) el.fontFamily = d.fontFamily;
              if (el.fontSize === undefined) el.fontSize = d.fontSize;
            }
            fix(el, id);
            if (el.label) {
              el.label.fontFamily ??= d.fontFamily;
              el.label.fontSize ??= d.fontSize;
              el.label.strokeColor ??= el.strokeColor;
              fix(el.label, id + ".label");
            }
            return el;
          });

      // Load the fonts before text is measured, or the sizes come from a fallback font.
      const fontName = Object.fromEntries(
        Object.entries(FONT_FAMILY).map(([k, v]) => [v, k]),
      );
      const families = new Set(),
        chars = new Set();
      for (const el of prepped)
        for (const t of [el, el.label]) {
          if (!t) continue;
          if (t.fontFamily) families.add(fontName[t.fontFamily]);
          for (const c of t.text ?? "") chars.add(c);
        }
      const sample = [...chars].join("") || "a";
      await loadFonts([...families].filter(Boolean), sample);
      for (const f of families) {
        if (f && !document.fonts.check(`20px "${f}"`, sample))
          issues.push({
            kind: "font",
            msg: `font "${f}" didn't load, so text sizes are wrong`,
          });
      }

      const elements = spec.scene
        ? prepped
        : convertToExcalidrawElements(prepped, { regenerateIds: false });

      // ---- Layout checks on the converted elements (real text sizes). ----
      const L = style.lint;
      const byId = new Map(elements.map((e) => [e.id, e]));
      const shapes = elements.filter((e) =>
        ["rectangle", "ellipse", "diamond", "frame"].includes(e.type),
      );
      const texts = elements.filter((e) => e.type === "text");
      const arrows = elements.filter((e) => e.type === "arrow" || e.type === "line");
      const box = (e) => ({ x1: e.x, y1: e.y, x2: e.x + e.width, y2: e.y + e.height });
      const inter = (a, b) =>
        Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) *
        Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
      const inside = (a, b) => a.x1 >= b.x1 && a.y1 >= b.y1 && a.x2 <= b.x2 && a.y2 <= b.y2;
      const gap = (a, b) => Math.max(b.x1 - a.x2, a.x1 - b.x2, b.y1 - a.y2, a.y1 - b.y2);
      const owner = (t) => t.containerId ?? t.id;
      const label = (e) =>
        e.type === "text" ? JSON.stringify(e.text.slice(0, 30)) : e.type;

      // Count what the diagram declares. Labels become extra text elements
      // after conversion and don't count.
      const declared = spec.elements.length;
      if (declared > L.maxElements)
        issues.push({
          kind: "size",
          msg: `${declared} elements, the limit is ${L.maxElements}. Split the diagram.`,
        });

      for (const t of texts) {
        if (t.fontSize < L.minFontSize)
          issues.push({
            kind: "font-size",
            id: owner(t),
            msg: `${label(t)} is ${t.fontSize}px, the minimum is ${L.minFontSize}px`,
          });
      }
      for (let i = 0; i < texts.length; i++)
        for (let j = i + 1; j < texts.length; j++) {
          const a = texts[i],
            b = texts[j];
          if (inter(box(a), box(b)) > 1)
            issues.push({
              kind: "text-overlap",
              id: `${owner(a)} ${owner(b)}`,
              msg: `${label(a)} overlaps ${label(b)}`,
            });
        }
      for (const t of texts.filter((t) => !t.containerId))
        for (const s of shapes) {
          const a = box(t),
            b = box(s);
          if (inter(a, b) > 1 && !inside(a, b))
            issues.push({
              kind: "text-crosses-shape",
              id: `${t.id} ${s.id}`,
              msg: `${label(t)} crosses the edge of ${s.type} ${s.id}`,
            });
        }
      for (let i = 0; i < shapes.length; i++)
        for (let j = i + 1; j < shapes.length; j++) {
          const a = box(shapes[i]),
            b = box(shapes[j]);
          if (inside(a, b) || inside(b, a)) continue;
          if (inter(a, b) > 1)
            issues.push({
              kind: "shape-overlap",
              id: `${shapes[i].id} ${shapes[j].id}`,
              msg: `${shapes[i].type} ${shapes[i].id} overlaps ${shapes[j].type} ${shapes[j].id}`,
            });
          else if (gap(a, b) < L.minGap)
            issues.push({
              kind: "tight",
              id: `${shapes[i].id} ${shapes[j].id}`,
              msg: `${shapes[i].id} and ${shapes[j].id} are ${Math.round(gap(a, b))}px apart, the minimum is ${L.minGap}px`,
            });
        }
      // An arrow that runs through a text it doesn't own hides the text.
      const segHitsBox = (p, q, b) => {
        for (let k = 0; k <= 20; k++) {
          const x = p[0] + ((q[0] - p[0]) * k) / 20,
            y = p[1] + ((q[1] - p[1]) * k) / 20;
          if (x > b.x1 + 2 && x < b.x2 - 2 && y > b.y1 + 2 && y < b.y2 - 2) return true;
        }
        return false;
      };
      for (const a of arrows) {
        const pts = a.points.map(([dx, dy]) => [a.x + dx, a.y + dy]);
        const ends = new Set(
          [a.startBinding?.elementId, a.endBinding?.elementId].filter(Boolean),
        );
        for (const t of texts) {
          if (t.containerId === a.id || ends.has(t.id) || ends.has(t.containerId)) continue;
          const b = box(t);
          for (let k = 1; k < pts.length; k++)
            if (segHitsBox(pts[k - 1], pts[k], b)) {
              issues.push({
                kind: "arrow-crosses-text",
                id: `${a.id} ${owner(t)}`,
                msg: `arrow ${a.id} runs through ${label(t)}`,
              });
              break;
            }
        }
      }
      // Excalidraw makes a shape bigger when its label doesn't fit. Arrows and
      // neighbors placed against the declared size then miss the real edges.
      if (!spec.scene)
        for (const src of spec.elements) {
          const el = src.id && byId.get(src.id);
          if (!el || !src.label || src.width == null || src.height == null) continue;
          if (el.width > src.width + 1 || el.height > src.height + 1)
            issues.push({
              kind: "label-resized",
              id: src.id,
              msg: `${src.type} ${src.id} grew from ${src.width} x ${src.height} to ${Math.ceil(el.width)} x ${Math.ceil(el.height)} to fit its label. Make it bigger or shorten the label.`,
            });
        }

      // A label on a short arrow covers the line, so the arrow reads as struck through.
      for (const t of texts) {
        const a = t.containerId && byId.get(t.containerId);
        if (!a || a.type !== "arrow") continue;
        let len = 0;
        for (let k = 1; k < a.points.length; k++)
          len += Math.hypot(
            a.points[k][0] - a.points[k - 1][0],
            a.points[k][1] - a.points[k - 1][1],
          );
        const need =
          (Math.abs(a.points.at(-1)[0]) >= Math.abs(a.points.at(-1)[1])
            ? t.width
            : t.height) +
          2 * L.arrowLabelGap;
        if (len < need)
          issues.push({
            kind: "short-arrow",
            id: a.id,
            msg: `arrow ${a.id} is ${Math.round(len)}px long, its label needs ${Math.round(need)}px. Lengthen it or put the label beside the arrow.`,
          });
      }
      spec.elements.forEach((src, i) => {
        if (src.type !== "arrow") return;
        const el = byId.get(src.id);
        if (!el) return;
        if (src.start && !el.startBinding)
          issues.push({ kind: "binding", id: src.id, msg: "arrow start is not bound" });
        if (src.end && !el.endBinding)
          issues.push({ kind: "binding", id: src.id, msg: "arrow end is not bound" });
      });

      // ---- Export with the official functions. ----
      const appState = {
        exportBackground: style.background !== "transparent",
        viewBackgroundColor:
          style.background === "transparent" ? "#ffffff" : style.background,
        exportWithDarkMode: style.theme === "dark",
      };
      const svgEl = await exportToSvg({
        elements,
        appState,
        files: null,
        exportPadding: style.padding,
      });
      const svg = svgEl.outerHTML;
      const scene = serializeAsJSON(
        elements,
        { viewBackgroundColor: appState.viewBackgroundColor },
        {},
        "local",
      );
      return { svg, scene, issues };
    },
    { spec, style },
  );

  writeFileSync(join(dir, name + ".svg"), result.svg);
  // The PNG is a screenshot of the SVG, so the check image is the file you embed.
  const shot = await browser.newPage({ deviceScaleFactor: style.scale });
  await shot.setContent(
    `<!doctype html><body style="margin:0;background:transparent">${result.svg}</body>`,
  );
  await shot.waitForTimeout(200);
  await shot
    .locator("svg")
    .first()
    .screenshot({
      path: join(dir, name + ".png"),
      omitBackground: style.background === "transparent",
    });
  if (!isScene) writeFileSync(join(dir, name + ".excalidraw"), result.scene);
  for (const e of errors) console.error("page error: " + e);
  for (const u of blocked) console.error("blocked a network request: " + u);
  console.log(`wrote ${join(dir, name)}.{${isScene ? "" : "excalidraw,"}svg,png}`);
  if (result.issues.length) {
    code = 3;
    console.log(`${result.issues.length} issue(s):`);
    for (const i of result.issues)
      console.log(`- [${i.kind}]${i.id ? " " + i.id : ""}: ${i.msg}`);
  } else {
    console.log("no layout issues");
  }
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  clearTimeout(timer);
  await browser.close();
  server.close();
}
process.exit(code);
