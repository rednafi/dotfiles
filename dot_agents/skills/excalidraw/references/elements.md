# Element format

Diagrams use the Excalidraw element skeleton format. The renderer passes the elements to the
official `convertToExcalidrawElements`, which fills in every field you leave out. Sources:

- Excalidraw docs, "Creating elements programmatically":
  https://docs.excalidraw.com/docs/@excalidraw/excalidraw/api/excalidraw-element-skeleton
- The element cheat sheet in the official Excalidraw MCP server:
  https://github.com/excalidraw/excalidraw-mcp (src/server.ts, MIT)

## File shape

A diagram file is a JSON array of elements, or an object with optional style overrides:

```json
{
  "style": { "theme": "dark", "colors": { "accent": "#7048e8" } },
  "elements": [ ... ]
}
```

Give every element an `id`. The renderer keeps your ids, so arrows can bind to them and the
layout report can name them.

## Shapes

`rectangle`, `ellipse`, and `diamond` take `x`, `y`, `width`, `height`. `x` and `y` are the
top-left corner.

```json
{
  "type": "rectangle",
  "id": "api",
  "x": 0,
  "y": 0,
  "width": 200,
  "height": 80,
  "label": { "text": "API server" }
}
```

- `label` centers the text in the shape. Use it for all text that belongs to a shape. Don't
  put a separate text element on top of a shape.
- If the label is too long, Excalidraw makes the shape bigger to fit it.
- `label` takes `text`, `fontSize`, `strokeColor`, `textAlign` (`left`, `center`, `right`),
  and `verticalAlign` (`top`, `middle`, `bottom`).
- `roundness: { "type": 3 }` rounds the corners of a rectangle.
- `strokeStyle`: `solid`, `dashed`, or `dotted`.
- `fillStyle`: `solid`, `hachure`, or `cross-hatch`. A fill shows only when
  `backgroundColor` isn't `transparent`.

## Text

Use a text element only for titles and notes that don't belong to a shape.

```json
{ "type": "text", "id": "title", "x": 0, "y": -60, "text": "Order flow", "fontSize": 28 }
```

- `x` is the left edge of the text. To center text on `cx`, set `x = cx - width / 2`. The
  width is about `characters * fontSize * 0.55`. The renderer measures the real width and
  reports overlaps.
- `\n` starts a new line.

## Arrows and lines

```json
{
  "type": "arrow",
  "id": "a1",
  "x": 200,
  "y": 40,
  "points": [
    [0, 0],
    [140, 0]
  ],
  "start": { "id": "api" },
  "end": { "id": "db" },
  "label": { "text": "SQL" }
}
```

- `points` are offsets from `x`, `y`. The first point is `[0, 0]`. Add more points for a
  bent arrow: `[[0, 0], [0, 60], [200, 60]]`.
- `start` and `end` bind the arrow to the elements with those ids. A bound arrow stays
  attached when someone moves a shape in Excalidraw. Start the arrow on the edge of the
  first shape and end it on the edge of the second.
- `startArrowhead` and `endArrowhead`: `null`, `arrow`, `bar`, `circle`, `triangle`,
  `diamond`, and the `_outline` forms of the last three. An arrow has
  `endArrowhead: "arrow"` by default.
- `label` puts the text on the middle of the arrow and cuts a gap in the line. Keep the
  arrow long enough for the label. The renderer reports short ones.
- `type: "line"` is the same element with no arrowheads.

## Other properties

These work on all elements: `strokeColor`, `backgroundColor`, `strokeWidth`, `strokeStyle`,
`roughness` (0 is neat, 1 is hand-drawn, 2 is rough), `opacity` (0 to 100), `angle`
(radians).

Colors are names from `style.json`, like `accent` or `good-fill`. Don't use hex values in a
diagram. A new hex value goes in the style first.

## Order

The array order is the drawing order. Put zone backgrounds first, then the shapes, then the
arrows, then the notes.
