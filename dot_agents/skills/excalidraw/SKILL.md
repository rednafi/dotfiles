---
name: excalidraw
description:
  Draws hand-drawn Excalidraw diagrams as SVG, PNG, and .excalidraw files with the official
  Excalidraw renderer, checks the layout, and fixes it until it's clean. Use when the user
  asks for an Excalidraw, hand-drawn, or sketch-style diagram, wants to change one, or wants
  to change the diagram style.
disable-model-invocation: true
---

# Draw Excalidraw diagrams

Draw, change, or restyle an Excalidraw diagram from the request that follows this skill.

## Files

Paths are relative to this skill directory. Run the commands from here.

- `references/elements.md`: the element format.
- `assets/example.json`: a finished diagram. Copy its sizes and spacing.
- `style.json`: the default style. It sets the font, colors, stroke, roughness, theme,
  background, and the limits for the layout checks.
- `scripts/render.mjs`: renders a diagram with the official `@excalidraw/excalidraw`
  functions in headless Chromium and checks the layout.

Everything the skill needs is inside this directory: pinned npm packages in `node_modules`,
Chromium in `.browsers`, and the renderer bundle in `dist`. The first render runs
`npm run setup` by itself, which needs network access once. After that, renders work
offline. `npm test` checks the whole setup.

## Steps

1. Read the request. Decide if it asks for a new diagram, a change to a diagram, or a style
   change. Ask if the subject or the output location is unclear.
2. If a render fails with a setup error, run `npm run setup`, then `npm test`. Report the
   output if `npm test` still fails.
3. Read `references/elements.md` and `assets/example.json`.
4. For a change to an existing diagram, find its source, `<name>.json`, next to the image.
   If `<name>.excalidraw` is newer than `<name>.json`, the user edited it in Excalidraw. Ask
   whether to keep the hand edits or to rebuild from the JSON. To keep them, edit the
   `.excalidraw` file and render it instead of the JSON.
5. For a style change, decide the scope:
   - For all diagrams, edit `style.json`.
   - For one diagram, add only the changed keys to the `style` object in its JSON file, for
     example `{ "theme": "dark" }`. See [Style](#style).
6. For a new diagram, plan the layout first. Pick the flow direction, the rows and columns,
   and the main element. Then write the elements to `<name>.json` in the user's project,
   next to where the image goes. Follow [Layout](#layout).
7. Render with an absolute path:

   ```sh
   node scripts/render.mjs /abs/path/<name>.json
   ```

   It writes `<name>.svg`, `<name>.png`, and `<name>.excalidraw` next to the input. Add
   `--out <dir>` to write them somewhere else. It exits with 0 when the layout is clean, 3
   when it finds issues, and 1 when the render fails.

8. Fix every issue in the report. Each issue names the element ids. Render again.
9. Read `<name>.png` with the read tool and go through [Visual check](#visual-check). The
   report can't see crowding or a confusing flow. Fix what you find and render again.
10. Repeat steps 7 to 9 until the exit code is 0 and the visual check passes. Stop after 6
    rounds.
11. After a change to `style.json`, render every diagram that uses it and check each one.

## Layout

- Use color names from `style.json`. Add a name to `style.json` before you use a new color.
- Use one accent color per diagram, on the element the diagram is about. Draw the rest in
  `ink` and `muted`.
- Use `good` and `bad` only to show a right way and a wrong way.
- Put `x`, `y`, `width`, and `height` on a 20px grid.
- Use a box of 200 x 80. Use 280 x 80 for a wide box and 140 x 60 for a small box.
- Leave 80px between boxes joined by an unlabeled arrow. For a labeled arrow, leave the
  label width plus 80px, rounded up to the grid.
- Use font size 20 for labels, 16 for notes and arrow labels, and 28 for a title.
- Put the text that belongs to a shape in the shape's `label`. Use text elements only for
  titles and notes.
- Bind each arrow that joins two shapes with `start` and `end`.
- Keep labels short: up to 4 words in a box and 2 words on an arrow.
- Use `strokeStyle: "dashed"` for optional or async paths and for zone outlines.
- Use at most 15 shapes. Split a bigger diagram into two.

## Visual check

Confirm each item in the PNG:

- The eye goes to the main element first.
- The flow reads in one direction, and no arrows cross.
- No text touches a line, an arrow, or other text.
- The spacing in each row and column is even.
- Each arrow points from the cause to the effect, or from the caller to the callee.
- Nothing is cut off at the edges.
- Every element helps make the point.

## Style

These keys work in `style.json` and in the `style` object of a diagram:

- `theme`: `light` or `dark`. Dark uses the Excalidraw dark mode export.
- `background`: a color, or `transparent`.
- `padding` and `scale`: the space around the diagram and the PNG pixel ratio.
- `defaults`: the values for elements that don't set them. `fontFamily` takes an Excalidraw
  font name: `Excalifont` (the current hand-drawn font), `Virgil` (the old one), `Nunito`,
  `Comic Shanns`, `Lilita One`, `Liberation Sans`, `Helvetica`, or `Cascadia`. The other
  keys are `fontSize`, `strokeColor`, `backgroundColor`, `fillStyle`, `strokeWidth`, and
  `roughness` (0 is neat, 1 is hand-drawn, 2 is rough).
- `colors`: the palette. Each name maps to a hex value.
- `lint`: `minFontSize`, `minGap`, `arrowLabelGap`, and `maxElements` for the checks.

## Rules

- Don't write hex values in a diagram. Use color names.
- Don't set `fontFamily`, `strokeWidth`, or `roughness` on elements. The style sets them.
- Don't put a text element on top of a shape. Use the shape's `label`.
- Don't overwrite a `.excalidraw` file that the user edited by hand without asking.
- Don't edit the SVG or PNG files. Edit the source and render again.
- Don't install the skill's packages or Chromium globally, and don't use another copy of
  Playwright. Use `npm run setup` in this directory.
- Don't report the diagram as done while the report lists issues or the visual check fails.

## Report

Give the paths of the SVG to embed, the PNG, the `.excalidraw` file, and the JSON source.
Say that the `.excalidraw` file opens on excalidraw.com for hand edits. If issues remain
after 6 rounds, list them.
