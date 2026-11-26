/* tslint:disable */
/* eslint-disable */

export class City {
    free(): void;
    [Symbol.dispose](): void;
    file_count(): number;
    /**
     * `data`: 5 floats per file [lines, agent, modified, human, unknown].
     * `palette`: 7 RGBA colours (28 bytes): bg, ground, agent, modified, human, unknown, edge.
     */
    constructor(width: number, height: number, data: Float32Array | number[], palette: Uint8Array | number[]);
    /**
     * File index under the pixel from the last render, or -1 for ground,
     * background or out-of-range coordinates.
     */
    pick(x: number, y: number): number;
    pixels_len(): number;
    /**
     * Address of the RGBA8 buffer in wasm memory (width * height * 4 bytes).
     */
    pixels_ptr(): number;
    /**
     * Clears to the background and draws the scene. `yaw` and `pitch` are in
     * radians; pitch is clamped to [0.15, 1.2].
     */
    render(yaw: number, pitch: number): void;
    /**
     * Reallocates the pixel, depth and id buffers.
     */
    resize(width: number, height: number): void;
    /**
     * Focuses one file (-1 for none). Other towers fade and the focused one
     * gets an outline. Out-of-range indices count as -1.
     */
    set_focus(index: number): void;
    /**
     * Scales tower heights: 0 draws only the ground, 1 is full height.
     */
    set_grow(t: number): void;
    /**
     * 0 none, 1 agent, 2 modified, 3 human, 4 unknown. Other roles fade.
     * Unknown modes are treated as 0.
     */
    set_highlight(mode: number): void;
    /**
     * Replaces the palette (28 bytes). Ignored if shorter than 28 bytes.
     */
    set_palette(palette: Uint8Array | number[]): void;
    /**
     * Shifts the projected scene by (dx, dy) in NDC units, after projection.
     * Each component is clamped to -0.9..0.9.
     */
    set_view_offset(dx: number, dy: number): void;
    /**
     * Zoom factor. 1 is the auto-fit; larger is closer. Clamped to 0.3..4.
     */
    set_zoom(z: number): void;
    /**
     * Screen bounds [x0, y0, x1, y1] of a file's tower in the last render.
     * [0, 0, 0, 0] if it is not visible or the index is out of range.
     */
    tower_rect(index: number): Float32Array;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_city_free: (a: number, b: number) => void;
    readonly city_file_count: (a: number) => number;
    readonly city_new: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly city_pick: (a: number, b: number, c: number) => number;
    readonly city_pixels_len: (a: number) => number;
    readonly city_pixels_ptr: (a: number) => number;
    readonly city_render: (a: number, b: number, c: number) => void;
    readonly city_resize: (a: number, b: number, c: number) => void;
    readonly city_set_focus: (a: number, b: number) => void;
    readonly city_set_grow: (a: number, b: number) => void;
    readonly city_set_highlight: (a: number, b: number) => void;
    readonly city_set_palette: (a: number, b: number, c: number) => void;
    readonly city_set_view_offset: (a: number, b: number, c: number) => void;
    readonly city_set_zoom: (a: number, b: number) => void;
    readonly city_tower_rect: (a: number, b: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
