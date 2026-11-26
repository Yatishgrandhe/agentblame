// Ambient types for the wasm-bindgen glue generated into src/wasm/codecity.js
// by crates/codecity/build.sh. Declared here so the app type-checks before the
// generated file exists. Keep in sync with the Rust exports.
declare module "@/wasm/codecity.js" {
  export default function init(
    module_or_path?: string | URL | { module_or_path: string | URL },
  ): Promise<{ memory: WebAssembly.Memory }>;

  export class City {
    constructor(width: number, height: number, data: Float32Array, palette: Uint8Array);
    resize(width: number, height: number): void;
    set_palette(palette: Uint8Array): void;
    render(yaw: number, pitch: number): void;
    pixels_ptr(): number;
    pixels_len(): number;
    pick(x: number, y: number): number;
    file_count(): number;
    free(): void;
  }
}
