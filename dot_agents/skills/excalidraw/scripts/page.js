// Browser entry. It exposes the official Excalidraw functions to render.mjs.
import React from "react";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  convertToExcalidrawElements,
  exportToSvg,
  serializeAsJSON,
  FONT_FAMILY,
} from "@excalidraw/excalidraw";

// Text is measured when elements are created, so the fonts have to be loaded
// first. Mounting the editor once registers the official font faces.
async function loadFonts(families, text) {
  if (!document.fonts.size) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px";
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(Excalidraw));
    for (let i = 0; i < 100 && !document.fonts.size; i++)
      await new Promise((r) => setTimeout(r, 50));
  }
  await Promise.all(families.map((f) => document.fonts.load(`20px "${f}"`, text)));
}

window.X = {
  convertToExcalidrawElements,
  exportToSvg,
  serializeAsJSON,
  FONT_FAMILY,
  loadFonts,
};
