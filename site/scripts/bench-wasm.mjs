#!/usr/bin/env node
// Times the codecity wasm renderer alone, outside the browser.
// Run from site/: node scripts/bench-wasm.mjs
//
// Instantiates public/wasm/codecity_bg.wasm through the wasm-bindgen glue's
// initSync, builds a City from src/data/city.json, and times N renders at each
// canvas size. Only City.render() is inside the timed loop; the pixel view is
// read once per frame the same way the React side does it.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WARMUP = 3;
const RUNS = 30;
const SIZES = [
  { label: "2560x1408 (uncapped DPR 2 at 1280x800)", width: 2560, height: 1408 },
  { label: "1600x880 (capped, about 1.4 MP)", width: 1600, height: 880 },
];

// 7 RGBA colours (28 bytes): bg, ground, agent, modified, human, unknown, edge.
const PALETTE = new Uint8Array([
  250, 250, 248, 255, // bg
  232, 232, 228, 255, // ground
  40, 90, 200, 255, // agent
  220, 120, 40, 255, // modified
  60, 160, 90, 255, // human
  150, 150, 150, 255, // unknown
  30, 30, 30, 255, // edge
]);

const glue = await import(join(SITE, "src", "wasm", "codecity.js"));
const wasmBytes = readFileSync(join(SITE, "public", "wasm", "codecity_bg.wasm"));
const cityJson = JSON.parse(readFileSync(join(SITE, "src", "data", "city.json"), "utf8"));

const wasm = glue.initSync({ module: wasmBytes });

// Same layout as src/lib/city.ts buildData: 5 floats per file.
const files = cityJson.files;
const data = new Float32Array(files.length * 5);
files.forEach((f, i) => data.set([f.lines, f.agent, f.modified, f.human, f.unknown], i * 5));

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

console.log(`files: ${files.length}, wasm: ${(wasmBytes.length / 1024).toFixed(0)} KiB`);

for (const size of SIZES) {
  const city = new glue.City(size.width, size.height, data, PALETTE);
  city.set_grow(1);
  city.set_zoom(1);

  for (let i = 0; i < WARMUP; i++) city.render(0.6 + i * 0.1, 0.5);

  const renderMs = [];
  const viewMs = [];
  for (let i = 0; i < RUNS; i++) {
    const yaw = 0.6 + i * (Math.PI * 2 / RUNS); // a full turn so no frame repeats
    const t0 = performance.now();
    city.render(yaw, 0.5);
    const t1 = performance.now();
    // Build the pixel view the way the React side does (no copy).
    new Uint8ClampedArray(wasm.memory.buffer, city.pixels_ptr(), city.pixels_len());
    const t2 = performance.now();
    renderMs.push(t1 - t0);
    viewMs.push(t2 - t1);
  }

  const total = renderMs.reduce((a, b) => a + b, 0);
  const avg = total / RUNS;
  console.log(
    `${size.label}: render median ${median(renderMs).toFixed(2)} ms, ` +
      `mean ${avg.toFixed(2)} ms, min ${Math.min(...renderMs).toFixed(2)} ms, ` +
      `max ${Math.max(...renderMs).toFixed(2)} ms, ` +
      `view ${median(viewMs).toFixed(3)} ms, ` +
      `max fps (wasm only) ${(1000 / median(renderMs)).toFixed(1)}`,
  );
  city.free();
}
