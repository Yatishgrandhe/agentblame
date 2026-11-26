"use client";

import { useEffect, useId, useRef, useState } from "react";
import { agentSharePercent, buildData, fileAgentPercent, formatNumber, resolveTotals } from "@/lib/city";
import { initCodecity, type CityInstance } from "@/lib/loadCodecity";
import { registerView, type FrameSource, type ViewHandle } from "@/lib/cityScheduler";
import type { CityData } from "@/types/city";
import styles from "./CodeCity.module.css";

type Props = {
  data: CityData;
  // Index into data.files of the tower to focus, or null. The parent owns this (auto-tour, inspector).
  focus?: number | null;
  // Called when the user focuses a tower with the pointer or the arrow keys.
  onFocusChange?: (index: number) => void;
  // Called on the first pointer or key interaction with the canvas.
  onInteract?: () => void;
  autoRotate?: boolean;
  label?: string;
};

type Status = "loading" | "ready" | "error";
type Offset = { dx: number; dy: number };

type Controller = {
  setRotate(on: boolean): void;
  setFocus(index: number | null): void;
};

// Methods added after the first crate release. Optional so an older wasm build still renders.
type CityExtras = {
  set_zoom?: (zoom: number) => void;
  set_view_offset?: (dx: number, dy: number) => void;
  set_grow?: (t: number) => void;
  set_focus?: (index: number) => void;
};

// Backing-store budget per canvas. The CSS size stays full; the bitmap is scaled down to fit.
const MAX_CANVAS_PIXELS = 1_600_000;
const MAX_DPR = 2;
const ROTATE_RAD_PER_S = 0.12;
// Caps the time step so a long stall (tab switch, GC) does not jump the camera.
const MAX_FRAME_DT_S = 0.25;
const DRAG_YAW_PER_PX = 0.01;
const DRAG_PITCH_PER_PX = 0.008;
const KEY_PITCH_STEP = 0.1;
const PITCH_MIN = 0.15;
const PITCH_MAX = 1.2;
const GROW_MS = 700;
const CLICK_SLOP_PX = 4;
const DEFAULT_CAMERA = { yaw: 0.6, pitch: 0.5, zoom: 1 };
// Order matches the 28-byte palette the Rust side expects: bg, ground, agent, modified, human, unknown, edge.
const PALETTE_VARS = ["--bg", "--surface", "--ai", "--modified", "--human", "--unknown", "--rule"] as const;

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

// Reads each CSS variable through a 1x1 canvas so any CSS color syntax becomes RGBA bytes.
// Called on mount and on a prefers-color-scheme change only.
function readPalette(ctx: CanvasRenderingContext2D): Uint8Array {
  const computed = getComputedStyle(document.documentElement);
  const out = new Uint8Array(PALETTE_VARS.length * 4);
  PALETTE_VARS.forEach((name, i) => {
    ctx.fillStyle = "#000000";
    ctx.fillStyle = computed.getPropertyValue(name).trim() || "#000000";
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillRect(0, 0, 1, 1);
    out.set(ctx.getImageData(0, 0, 1, 1).data, i * 4);
  });
  return out;
}

function describeCity(data: CityData): string {
  const lines = data.files.reduce((sum, f) => sum + f.lines, 0);
  const share = agentSharePercent(resolveTotals(data)).toFixed(1);
  return `${data.repo} as a 3D city: ${data.files.length} files, ${formatNumber(lines)} lines, ${share}% agent-written. Hover or click a tower to inspect it. Left and right arrow keys move between files.`;
}

export function CodeCity({ data, focus = null, onFocusChange, onInteract, autoRotate = false, label }: Props) {
  const files = data.files;
  const hintId = useId();
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<Controller | null>(null);
  const onFocusRef = useRef(onFocusChange);
  const onInteractRef = useRef(onInteract);
  const [status, setStatus] = useState<Status>("loading");
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    onFocusRef.current = onFocusChange;
    onInteractRef.current = onInteract;
  }, [onFocusChange, onInteract]);

  // Renderer, input and animation. Per-frame state lives in closure variables, never in React state.
  // The shared scheduler draws this instance only while it is on screen, dirty, and the tab is visible.
  useEffect(() => {
    const frame = frameRef.current;
    const canvas = canvasRef.current;
    if (!frame || !canvas) return;
    // Typed constants keep the narrowing inside the closures below.
    const root: HTMLDivElement = frame;
    const surface: HTMLCanvasElement = canvas;

    const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const schemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    // Indices sorted by size, largest first: the keyboard walks this order.
    const order = files.map((_, i) => i).sort((a, b) => files[b].lines - files[a].lines);

    let disposed = false;
    let city: CityInstance | null = null;
    let memory: WebAssembly.Memory | null = null;
    let drawCtx: CanvasRenderingContext2D | null = null;
    let paletteCtx: CanvasRenderingContext2D | null = null;
    // One ImageData per canvas size, reused every frame.
    let image: ImageData | null = null;
    // Typed view over wasm memory; rebuilt only when memory.buffer changes or after a resize.
    let pixels: Uint8ClampedArray | null = null;
    let pixelsBuffer: ArrayBufferLike | null = null;
    let pixelsStale = true;
    let resizePending = false;
    let handle: ViewHandle | null = null;
    // Timestamp of the last animated frame. 0 when idle, so the next frame has dt = 0.
    let lastTime = 0;
    let width = 0;
    let height = 0;

    // Scene state. Written by input and animation, read by draw(). Not React state.
    let yaw = DEFAULT_CAMERA.yaw;
    let pitch = DEFAULT_CAMERA.pitch;
    const zoom = DEFAULT_CAMERA.zoom;
    let growT = reduceQuery.matches ? 1 : 0;
    let grow: { start: number | null; dur: number } | null = null;
    let rotate = false;
    const offset: Offset = { dx: 0, dy: 0 };

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let hovering = false;
    // The focused tower: the one the inspector shows and the wasm renderer highlights.
    let active: number | null = null;

    const wake = () => handle?.request();

    const isRotating = () => rotate && !reduceQuery.matches && !dragging && !hovering;

    const describe = (index: number): string => {
      const f = files[index];
      return `${f.path}, ${formatNumber(f.lines)} lines, ${fileAgentPercent(f)}% agent-written.`;
    };

    // Changes the focused tower. `notify` is true for user input, so the parent hears about it.
    function setActive(next: number | null, notify: boolean) {
      if (next === active) return;
      active = next;
      if (notify && next !== null) onFocusRef.current?.(next);
      wake();
    }

    // Backing store: CSS size times DPR, scaled down so width * height <= MAX_CANVAS_PIXELS.
    function backingSize(): { w: number; h: number } {
      const cssW = Math.max(1, root.clientWidth);
      const cssH = Math.max(1, root.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const scale = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / (cssW * cssH)));
      return { w: Math.max(1, Math.floor(cssW * scale)), h: Math.max(1, Math.floor(cssH * scale)) };
    }

    function setSurface(w: number, h: number) {
      width = w;
      height = h;
      surface.width = w;
      surface.height = h;
      image = new ImageData(w, h);
      pixelsStale = true;
    }

    // Returns the cached view over the wasm RGBA buffer, rebuilding it only when needed.
    function pixelView(c: CityInstance, mem: WebAssembly.Memory): Uint8ClampedArray {
      let view = pixels;
      if (view === null || pixelsStale || pixelsBuffer !== mem.buffer) {
        view = new Uint8ClampedArray(mem.buffer, c.pixels_ptr(), c.pixels_len());
        pixels = view;
        pixelsBuffer = mem.buffer;
        pixelsStale = false;
      }
      return view;
    }

    // Pushes the scene state into wasm, renders, copies the pixels into the reused ImageData and presents it.
    function draw() {
      if (!city || !memory || !drawCtx || !image) return;
      const ext = city as unknown as CityExtras;
      if (typeof ext.set_zoom === "function") ext.set_zoom(zoom);
      if (typeof ext.set_view_offset === "function") ext.set_view_offset(offset.dx, offset.dy);
      if (typeof ext.set_grow === "function") ext.set_grow(growT);
      if (typeof ext.set_focus === "function") ext.set_focus(active ?? -1);
      city.render(yaw, pitch);
      image.data.set(pixelView(city, memory));
      drawCtx.putImageData(image, 0, 0);
    }

    // The only place wasm resize() is called. Runs in the rAF tick after a ResizeObserver callback.
    function applyResize() {
      resizePending = false;
      if (!city) return;
      const { w, h } = backingSize();
      if (w === width && h === height) return;
      city.resize(w, h);
      setSurface(w, h);
    }

    // Tower growth runs from the first drawn frame, over GROW_MS of real time.
    function startIntro() {
      if (reduceQuery.matches) {
        growT = 1;
        grow = null;
      } else {
        growT = 0;
        grow = { start: null, dur: GROW_MS };
      }
    }

    const source: FrameSource = {
      frame(now) {
        if (disposed || !city) return false;
        if (resizePending) applyResize();
        const dt = lastTime === 0 ? 0 : clamp((now - lastTime) / 1000, 0, MAX_FRAME_DT_S);
        lastTime = now;
        let animating = false;
        if (isRotating()) {
          yaw += ROTATE_RAD_PER_S * dt;
          animating = true;
        }
        if (grow) {
          const g = grow;
          if (g.start === null) g.start = now;
          const t = Math.min(1, (now - g.start) / g.dur);
          growT = easeOutCubic(t);
          if (t >= 1) grow = null;
          else animating = true;
        }
        if (!animating) lastTime = 0;
        draw();
        return animating;
      },
    };

    // Maps a pointer position to a file index using the last rendered frame.
    function pickAt(clientX: number, clientY: number): number | null {
      if (!city) return null;
      const rect = surface.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      const x = (clientX - rect.left) * (width / rect.width);
      const y = (clientY - rect.top) * (height / rect.height);
      const index = city.pick(x, y);
      return index >= 0 && index < files.length ? index : null;
    }

    const controller: Controller = {
      setRotate(on) {
        rotate = on;
        wake();
      },
      setFocus(index) {
        // Parent-driven changes (auto-tour, reset) do not notify the parent back.
        setActive(index, false);
      },
    };
    controllerRef.current = controller;

    const interact = () => onInteractRef.current?.();

    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") hovering = true;
      interact();
    };

    const onPointerDown = (e: PointerEvent) => {
      interact();
      if (e.pointerType === "mouse" && e.button !== 0) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      surface.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (dragging) {
        if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) > CLICK_SLOP_PX) moved = true;
        yaw += (e.clientX - lastX) * DRAG_YAW_PER_PX;
        pitch = clamp(pitch + (e.clientY - lastY) * DRAG_PITCH_PER_PX, PITCH_MIN, PITCH_MAX);
        lastX = e.clientX;
        lastY = e.clientY;
        wake();
        return;
      }
      if (e.pointerType === "touch") return;
      const index = pickAt(e.clientX, e.clientY);
      if (index !== null) setActive(index, true);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      if (surface.hasPointerCapture(e.pointerId)) surface.releasePointerCapture(e.pointerId);
      if (moved) {
        wake();
        return;
      }
      const index = pickAt(e.clientX, e.clientY);
      if (index !== null) setActive(index, true);
    };

    const onPointerCancel = () => {
      dragging = false;
      wake();
    };

    const onPointerLeave = (e: PointerEvent) => {
      if (e.pointerType === "mouse") hovering = false;
      wake();
    };

    // Keyboard: arrows walk files largest first, up/down tilt the city.
    const onKeyDown = (e: KeyboardEvent) => {
      interact();
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const dir = e.key === "ArrowRight" ? 1 : -1;
        const n = order.length;
        const pos = active === null ? -1 : order.indexOf(active);
        const nextPos = pos < 0 ? (dir > 0 ? 0 : n - 1) : (pos + dir + n) % n;
        const next = order[nextPos];
        setActive(next, true);
        setAnnouncement(describe(next));
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const step = (e.shiftKey ? 2.5 : 1) * KEY_PITCH_STEP;
        pitch = clamp(pitch + (e.key === "ArrowUp" ? -step : step), PITCH_MIN, PITCH_MAX);
        wake();
      }
    };

    const onScheme = () => {
      if (city && paletteCtx) {
        city.set_palette(readPalette(paletteCtx));
        wake();
      }
    };

    const onReduce = () => {
      if (reduceQuery.matches) {
        grow = null;
        growT = 1;
      }
      wake();
    };

    handle = registerView(source);
    // Only the ResizeObserver flags a resize; the rAF tick applies it, so bursts collapse into one call.
    const ro = new ResizeObserver(() => {
      resizePending = true;
      wake();
    });
    ro.observe(root);
    const io = new IntersectionObserver(([entry]) => {
      handle?.setVisible(entry.isIntersecting);
    });
    io.observe(surface);

    surface.addEventListener("pointerenter", onPointerEnter);
    surface.addEventListener("pointerdown", onPointerDown);
    surface.addEventListener("pointermove", onPointerMove);
    surface.addEventListener("pointerup", onPointerUp);
    surface.addEventListener("pointercancel", onPointerCancel);
    surface.addEventListener("pointerleave", onPointerLeave);
    surface.addEventListener("keydown", onKeyDown);
    schemeQuery.addEventListener("change", onScheme);
    reduceQuery.addEventListener("change", onReduce);

    (async () => {
      try {
        const runtime = await initCodecity();
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const g = surface.getContext("2d");
        if (!ctx || !g) throw new Error("2D canvas is unavailable");
        if (disposed) return;
        paletteCtx = ctx;
        drawCtx = g;
        memory = runtime.memory;
        const size = backingSize();
        setSurface(size.w, size.h);
        resizePending = false;
        city = new runtime.mod.City(width, height, buildData(files), readPalette(ctx));
        // The intro starts here, so the first drawn frame already has towers rising.
        startIntro();
        setStatus("ready");
        wake();
      } catch {
        if (!disposed) setStatus("error");
      }
    })();

    return () => {
      disposed = true;
      handle?.dispose();
      handle = null;
      controllerRef.current = null;
      ro.disconnect();
      io.disconnect();
      surface.removeEventListener("pointerenter", onPointerEnter);
      surface.removeEventListener("pointerdown", onPointerDown);
      surface.removeEventListener("pointermove", onPointerMove);
      surface.removeEventListener("pointerup", onPointerUp);
      surface.removeEventListener("pointercancel", onPointerCancel);
      surface.removeEventListener("pointerleave", onPointerLeave);
      surface.removeEventListener("keydown", onKeyDown);
      schemeQuery.removeEventListener("change", onScheme);
      reduceQuery.removeEventListener("change", onReduce);
      city?.free();
      city = null;
      memory = null;
      image = null;
      pixels = null;
    };
  }, [files]);

  // Prop changes go to the running renderer through the controller (declared effects run in order).
  useEffect(() => {
    controllerRef.current?.setFocus(focus);
  }, [focus]);

  useEffect(() => {
    controllerRef.current?.setRotate(autoRotate);
  }, [autoRotate]);

  if (status === "error") {
    const topFiles = [...files].sort((a, b) => b.lines - a.lines).slice(0, 10);
    return (
      <div className={styles.fallback}>
        <table>
          <caption>Top 10 files by line count (static view)</caption>
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col">Lines</th>
              <th scope="col">Agent-written</th>
            </tr>
          </thead>
          <tbody>
            {topFiles.map((f) => (
              <tr key={f.path}>
                <td className="mono">{f.path}</td>
                <td>{formatNumber(f.lines)}</td>
                <td>{fileAgentPercent(f)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div ref={frameRef} className={styles.frame}>
      <canvas
        ref={canvasRef}
        className={styles.canvas}
        role="application"
        aria-label={label ?? describeCity(data)}
        aria-describedby={hintId}
        tabIndex={0}
      />
      <p id={hintId} className="sr-only">
        Left and right arrows move between files, largest first. Up and down arrows tilt the city.
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {status === "loading" ? (
        <div className={styles.status} role="status">
          Loading 3D view…
        </div>
      ) : null}
    </div>
  );
}
