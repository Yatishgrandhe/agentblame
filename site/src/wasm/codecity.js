/* @ts-self-types="./codecity.d.ts" */

export class City {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CityFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_city_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    file_count() {
        const ret = wasm.city_file_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * `data`: 5 floats per file [lines, agent, modified, human, unknown].
     * `palette`: 7 RGBA colours (28 bytes): bg, ground, agent, modified, human, unknown, edge.
     * @param {number} width
     * @param {number} height
     * @param {Float32Array | number[]} data
     * @param {Uint8Array | number[]} palette
     */
    constructor(width, height, data, palette) {
        const val3 = +width;
        const val4 = +height;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArrayF32ToWasm0(data, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray8ToWasm0(palette, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        const ret = wasm.city_new(val3, val4, ptr0, len0, ptr1, len1);
        this.__wbg_ptr = ret;
        CityFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * File index under the pixel from the last render, or -1 for ground,
     * background or out-of-range coordinates.
     * @param {number} x
     * @param {number} y
     * @returns {number}
     */
    pick(x, y) {
        const ret = wasm.city_pick(this.__wbg_ptr, x, y);
        return ret;
    }
    /**
     * @returns {number}
     */
    pixels_len() {
        const ret = wasm.city_pixels_len(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Address of the RGBA8 buffer in wasm memory (width * height * 4 bytes).
     * @returns {number}
     */
    pixels_ptr() {
        const ret = wasm.city_pixels_ptr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Clears to the background and draws the scene. `yaw` and `pitch` are in
     * radians; pitch is clamped to [0.15, 1.2].
     * @param {number} yaw
     * @param {number} pitch
     */
    render(yaw, pitch) {
        wasm.city_render(this.__wbg_ptr, yaw, pitch);
    }
    /**
     * Reallocates the pixel, depth and id buffers.
     * @param {number} width
     * @param {number} height
     */
    resize(width, height) {
        wasm.city_resize(this.__wbg_ptr, width, height);
    }
    /**
     * Focuses one file (-1 for none). Other towers fade and the focused one
     * gets an outline. Out-of-range indices count as -1.
     * @param {number} index
     */
    set_focus(index) {
        wasm.city_set_focus(this.__wbg_ptr, index);
    }
    /**
     * Scales tower heights: 0 draws only the ground, 1 is full height.
     * @param {number} t
     */
    set_grow(t) {
        wasm.city_set_grow(this.__wbg_ptr, t);
    }
    /**
     * 0 none, 1 agent, 2 modified, 3 human, 4 unknown. Other roles fade.
     * Unknown modes are treated as 0.
     * @param {number} mode
     */
    set_highlight(mode) {
        wasm.city_set_highlight(this.__wbg_ptr, mode);
    }
    /**
     * Replaces the palette (28 bytes). Ignored if shorter than 28 bytes.
     * @param {Uint8Array | number[]} palette
     */
    set_palette(palette) {
        const ptr0 = passArray8ToWasm0(palette, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        wasm.city_set_palette(this.__wbg_ptr, ptr0, len0);
    }
    /**
     * Shifts the projected scene by (dx, dy) in NDC units, after projection.
     * Each component is clamped to -0.9..0.9.
     * @param {number} dx
     * @param {number} dy
     */
    set_view_offset(dx, dy) {
        wasm.city_set_view_offset(this.__wbg_ptr, dx, dy);
    }
    /**
     * Zoom factor. 1 is the auto-fit; larger is closer. Clamped to 0.3..4.
     * @param {number} z
     */
    set_zoom(z) {
        wasm.city_set_zoom(this.__wbg_ptr, z);
    }
    /**
     * Screen bounds [x0, y0, x1, y1] of a file's tower in the last render.
     * [0, 0, 0, 0] if it is not visible or the index is out of range.
     * @param {number} index
     * @returns {Float32Array}
     */
    tower_rect(index) {
        const ret = wasm.city_tower_rect(this.__wbg_ptr, index);
        var v1 = getArrayF32FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
}
if (Symbol.dispose) City.prototype[Symbol.dispose] = City.prototype.free;
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./codecity_bg.js": import0,
    };
}

const CityFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_city_free(ptr, 1));

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getFloat32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedFloat32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('codecity_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
