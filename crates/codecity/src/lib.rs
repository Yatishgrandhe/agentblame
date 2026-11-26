//! codecity: a software-rendered 3D "code city" for the agentblame landing page.
//!
//! One tower per file on a ground plane. Tower height follows the line count
//! and each tower is stacked bottom to top as unknown, human, modified, agent.
//! Everything is rasterized on the CPU into an RGBA8 buffer that lives in wasm
//! linear memory; the JS side wraps it in an ImageData.
//!
//! Contract: see site/SPEC.md section 3 and site/SPEC-v2.md section A.

use std::cmp::Ordering;
use wasm_bindgen::prelude::*;

type V3 = [f32; 3];

/// Palette slots, in the order the JS side sends them (7 x RGBA = 28 bytes).
const SLOT_BG: usize = 0;
const SLOT_GROUND: usize = 1;
const SLOT_AGENT: usize = 2;
const SLOT_MODIFIED: usize = 3;
const SLOT_HUMAN: usize = 4;
const SLOT_UNKNOWN: usize = 5;
const SLOT_EDGE: usize = 6;
const PALETTE_BYTES: usize = 28;

/// Used when the caller passes no (or a short) palette.
const DEFAULT_PALETTE: [u8; PALETTE_BYTES] = [
    0xf5, 0xf6, 0xf4, 0xff, // bg
    0xe4, 0xe7, 0xe2, 0xff, // ground
    0x1e, 0x56, 0xd9, 0xff, // agent
    0xb4, 0x53, 0x09, 0xff, // modified
    0x2f, 0x7d, 0x5f, 0xff, // human
    0xb9, 0xbd, 0xb8, 0xff, // unknown
    0x16, 0x18, 0x1b, 0xff, // edge
];

const FOOTPRINT: f32 = 1.0;
const GAP: f32 = 0.35;
const PITCH: f32 = FOOTPRINT + GAP;
const GROUND_MARGIN: f32 = 0.25;
const BASE_HEIGHT: f32 = 0.25;
const HEIGHT_SCALE: f32 = 3.0;
const FOV_Y_DEG: f32 = 38.0;
const PITCH_MIN: f32 = 0.15;
const PITCH_MAX: f32 = 1.2;
const PITCH_DEFAULT: f32 = 0.6;
const LIGHT_DIR: V3 = [-0.45, 0.85, 0.35];
const UP: V3 = [0.0, 1.0, 0.0];
const TOP_BOOST: f32 = 1.06;
const EDGE_MIX: f32 = 0.35;
const MAX_DIM: f64 = 8192.0;
const MAX_PIXELS: usize = 1 << 24;

/// Auto-fit: every fit point (tower and ground corners), shifted by the view
/// offset, must land within +-FIT_NDC on both axes.
const FIT_NDC: f32 = 0.96;
/// The fit is the worst case over this many evenly spaced yaws.
const FIT_YAWS: usize = 16;
const FIT_ITERS: usize = 24;
/// Fixed-point steps that centre the aim point on the projected fit bbox.
const AIM_ITERS: usize = 8;
/// Regularises the 3x3 solve in `centre_aim` (world units squared).
const AIM_RIDGE: f32 = 1e-4;
/// The cached fit is reused until the pitch moves by more than this (radians).
const FIT_PITCH_TOL: f32 = 0.02;
/// Near plane as a fraction of the camera distance. Geometry closer than this
/// is clipped, not dropped.
const NEAR_FRAC: f32 = 0.05;

const ZOOM_MIN: f32 = 0.3;
const ZOOM_MAX: f32 = 4.0;
/// Fraction of the way toward the background that other towers fade under focus.
const FOCUS_DIM: f32 = 0.55;
/// Fraction of the way toward the background that other roles fade under highlight.
const HIGHLIGHT_DIM: f32 = 0.72;
/// Width of the focus outline, in pixels.
const FOCUS_RING_PX: isize = 2;

/// Segment roles indexed like `Rec::counts`: agent, modified, human, unknown.
const SEG_SLOTS: [usize; 4] = [SLOT_AGENT, SLOT_MODIFIED, SLOT_HUMAN, SLOT_UNKNOWN];

#[inline]
fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
#[inline]
fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline]
fn scale(a: V3, s: f32) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
#[inline]
fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline]
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn normalize(v: V3) -> V3 {
    let l = dot(v, v).sqrt();
    if l > 0.0 && l.is_finite() {
        scale(v, 1.0 / l)
    } else {
        v
    }
}
/// Non-finite and negative counts become 0.
#[inline]
fn sane(v: f32) -> f32 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

// ---------------------------------------------------------------------------
// Input data
// ---------------------------------------------------------------------------

/// One file. `counts` order: agent, modified, human, unknown (line counts).
#[derive(Clone, Copy, Default)]
struct Rec {
    lines: f32,
    counts: [f32; 4],
}

/// Parses 5 floats per file: [lines, agent, modified, human, unknown].
fn parse_data(data: &[f32]) -> Vec<Rec> {
    data.chunks_exact(5)
        .map(|c| Rec {
            lines: sane(c[0]),
            counts: [sane(c[1]), sane(c[2]), sane(c[3]), sane(c[4])],
        })
        .collect()
}

/// Parses 7 RGBA colors; falls back to the default palette if short.
fn parse_palette(p: &[u8]) -> [[u8; 3]; 7] {
    let src: &[u8] = if p.len() >= PALETTE_BYTES {
        p
    } else {
        &DEFAULT_PALETTE
    };
    let mut out = [[0u8; 3]; 7];
    for (i, slot) in out.iter_mut().enumerate() {
        slot.copy_from_slice(&src[i * 4..i * 4 + 3]);
    }
    out
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Placed {
    file: usize,
    cx: f32,
    cz: f32,
    height: f32,
}

struct Layout {
    placed: Vec<Placed>,
    /// Half extent of the tower grid (ground margin not included).
    half_x: f32,
    half_z: f32,
    max_height: f32,
}

/// Sorts files by lines (desc) and places them on a near-square grid centred
/// on the origin.
fn layout(recs: &[Rec]) -> Layout {
    let n = recs.len();
    if n == 0 {
        return Layout {
            placed: Vec::new(),
            half_x: 0.0,
            half_z: 0.0,
            max_height: 0.0,
        };
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        recs[b]
            .lines
            .partial_cmp(&recs[a].lines)
            .unwrap_or(Ordering::Equal)
            .then(a.cmp(&b))
    });
    let max_lines = recs[order[0]].lines;

    let mut cols = 1usize;
    while cols * cols < n {
        cols += 1;
    }
    let rows = (n + cols - 1) / cols;
    let ox = (cols - 1) as f32 * PITCH * 0.5;
    let oz = (rows - 1) as f32 * PITCH * 0.5;

    let mut placed = Vec::with_capacity(n);
    let mut max_height = 0.0f32;
    for (rank, &file) in order.iter().enumerate() {
        let col = rank % cols;
        let row = rank / cols;
        let ratio = if max_lines > 0.0 {
            (recs[file].lines / max_lines).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let height = BASE_HEIGHT + HEIGHT_SCALE * ratio.sqrt();
        max_height = max_height.max(height);
        placed.push(Placed {
            file,
            cx: col as f32 * PITCH - ox,
            cz: row as f32 * PITCH - oz,
            height,
        });
    }
    Layout {
        placed,
        half_x: ox + FOOTPRINT * 0.5,
        half_z: oz + FOOTPRINT * 0.5,
        max_height,
    }
}

/// Orbit centre: middle of the tallest tower's height, on the origin in x and z.
fn scene_center(l: &Layout) -> V3 {
    [0.0, l.max_height * 0.5, 0.0]
}

/// Points the auto-fit keeps on screen: all eight corners of every tower at
/// full height (grow ignored), plus the four ground corners.
fn fit_points(l: &Layout) -> Vec<V3> {
    let gx = l.half_x + GROUND_MARGIN;
    let gz = l.half_z + GROUND_MARGIN;
    let h = FOOTPRINT * 0.5;
    let mut pts = Vec::with_capacity(l.placed.len() * 8 + 4);
    for &x in &[-gx, gx] {
        for &z in &[-gz, gz] {
            pts.push([x, 0.0, z]);
        }
    }
    for p in &l.placed {
        for &x in &[p.cx - h, p.cx + h] {
            for &z in &[p.cz - h, p.cz + h] {
                for &y in &[0.0, p.height] {
                    pts.push([x, y, z]);
                }
            }
        }
    }
    pts
}

/// One stacked band of a tower, from `y0` to `y1` (world units).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Seg {
    slot: usize,
    y0: f32,
    y1: f32,
}

/// Splits a tower into bands, bottom to top: unknown, human, modified, agent.
/// Zero bands are skipped. A tower with no authorship counts is one unknown band.
fn stack_segments(counts: [f32; 4], height: f32) -> Vec<Seg> {
    let total: f32 = counts.iter().sum();
    if !(total > 0.0) {
        return vec![Seg {
            slot: SLOT_UNKNOWN,
            y0: 0.0,
            y1: height,
        }];
    }
    let mut out = Vec::with_capacity(4);
    let mut y = 0.0f32;
    for &i in &[3usize, 2, 1, 0] {
        let c = counts[i];
        if c <= 0.0 {
            continue;
        }
        let y1 = y + height * (c / total);
        out.push(Seg {
            slot: SEG_SLOTS[i],
            y0: y,
            y1,
        });
        y = y1;
    }
    if let Some(last) = out.last_mut() {
        last.y1 = height;
    }
    out
}

// ---------------------------------------------------------------------------
// Scene geometry
// ---------------------------------------------------------------------------

/// A world-space planar quad with a flat colour. Colour is recomputed when the
/// palette changes; `shade` depends only on the normal and the top-face boost.
#[derive(Clone, Copy)]
struct Quad {
    v: [V3; 4],
    n: V3,
    slot: usize,
    shade: f32,
    id: i32,
    rgb: [u8; 3],
}

fn push_quad(out: &mut Vec<Quad>, v: [V3; 4], n: V3, slot: usize, top: bool, id: i32, light: V3) {
    let mut shade = 0.58 + 0.42 * dot(n, light).max(0.0);
    if top {
        shade *= TOP_BOOST;
    }
    out.push(Quad {
        v,
        n,
        slot,
        shade,
        id,
        rgb: [0; 3],
    });
}

fn build_quads(l: &Layout, recs: &[Rec], light: V3) -> Vec<Quad> {
    let mut quads = Vec::new();
    if l.placed.is_empty() {
        return quads;
    }
    let gx = l.half_x + GROUND_MARGIN;
    let gz = l.half_z + GROUND_MARGIN;
    push_quad(
        &mut quads,
        [[-gx, 0.0, -gz], [gx, 0.0, -gz], [gx, 0.0, gz], [-gx, 0.0, gz]],
        UP,
        SLOT_GROUND,
        false,
        -1,
        light,
    );

    let h = FOOTPRINT * 0.5;
    for p in &l.placed {
        let (x0, x1) = (p.cx - h, p.cx + h);
        let (z0, z1) = (p.cz - h, p.cz + h);
        let id = p.file as i32;
        let segs = stack_segments(recs[p.file].counts, p.height);
        let last = segs.len() - 1;
        for (k, s) in segs.iter().enumerate() {
            let (y0, y1, slot) = (s.y0, s.y1, s.slot);
            push_quad(
                &mut quads,
                [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
                [0.0, 0.0, 1.0],
                slot,
                false,
                id,
                light,
            );
            push_quad(
                &mut quads,
                [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
                [0.0, 0.0, -1.0],
                slot,
                false,
                id,
                light,
            );
            push_quad(
                &mut quads,
                [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
                [1.0, 0.0, 0.0],
                slot,
                false,
                id,
                light,
            );
            push_quad(
                &mut quads,
                [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
                [-1.0, 0.0, 0.0],
                slot,
                false,
                id,
                light,
            );
            if k == last {
                push_quad(
                    &mut quads,
                    [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
                    UP,
                    slot,
                    true,
                    id,
                    light,
                );
            }
        }
    }
    quads
}

fn refresh_colors(quads: &mut [Quad], pal: &[[u8; 3]; 7]) {
    for q in quads.iter_mut() {
        let c = pal[q.slot];
        for k in 0..3 {
            q.rgb[k] = ((c[k] as f32) * q.shade + 0.5).min(255.0) as u8;
        }
    }
}

// ---------------------------------------------------------------------------
// Camera and rasterizer
// ---------------------------------------------------------------------------

struct Cam {
    eye: V3,
    r: V3,
    u: V3,
    f: V3,
    tan_v: f32,
    tan_h: f32,
    near: f32,
    w: f32,
    h: f32,
    /// Screen-pixel shift produced by the NDC view offset.
    off: [f32; 2],
}

impl Cam {
    /// View-space coordinates of a world point: x right, y up, z forward.
    #[inline]
    fn view(&self, p: &V3) -> V3 {
        let d = sub(*p, self.eye);
        [dot(d, self.r), dot(d, self.u), dot(d, self.f)]
    }

    /// Screen x, screen y (pixels, y down) and 1/depth for a view-space point
    /// with z > 0. The view offset is applied after projection.
    #[inline]
    fn screen(&self, v: V3) -> V3 {
        let zv = v[2];
        let sx = (0.5 + 0.5 * v[0] / (zv * self.tan_h)) * self.w + self.off[0];
        let sy = (0.5 - 0.5 * v[1] / (zv * self.tan_v)) * self.h + self.off[1];
        [sx, sy, 1.0 / zv]
    }

    /// Projects a world point, or None if it is closer than the near plane.
    #[cfg(test)]
    fn project(&self, p: &V3) -> Option<V3> {
        let v = self.view(p);
        if v[2] > self.near {
            Some(self.screen(v))
        } else {
            None
        }
    }
}

/// Orbit camera around `center` at distance `dist`. `offset` is the NDC view
/// offset, converted here to screen pixels.
fn make_cam(center: V3, dist: f32, w: f32, h: f32, yaw: f32, pitch: f32, offset: [f32; 2]) -> Cam {
    let tan_v = (FOV_Y_DEG * 0.5).to_radians().tan();
    let tan_h = tan_v * (w / h);
    let (sp, cp) = pitch.sin_cos();
    let (sy, cy) = yaw.sin_cos();
    let dir = [cp * sy, sp, cp * cy];
    let eye = add(center, scale(dir, dist));
    let f = scale(dir, -1.0);
    let r = normalize(cross(f, UP));
    let u = cross(r, f);
    Cam {
        eye,
        r,
        u,
        f,
        tan_v,
        tan_h,
        near: dist * NEAR_FRAC,
        w,
        h,
        off: [offset[0] * 0.5 * w, -offset[1] * 0.5 * h],
    }
}

/// Smallest camera distance at which every fit point, shifted by the NDC view
/// offset `off`, lies within +-FIT_NDC on both axes. This is the worst case over
/// FIT_YAWS yaws for this pitch and aspect, so framing does not change while the
/// city rotates. `pts` are relative to the scene centre. Returns the distance and
/// the yaw that needs it.
fn fit_distance(pts: &[V3], w: f32, h: f32, pitch: f32, off: [f32; 2]) -> (f32, f32) {
    let tan_v = (FOV_Y_DEG * 0.5).to_radians().tan();
    let tan_h = tan_v * (w / h);
    let (sp, cp) = pitch.sin_cos();
    let rad = pts.iter().fold(0.0f32, |m, p| m.max(dot(*p, *p))).sqrt().max(1.0);
    // Every point is within `rad` of the centre, so 2*rad is always in front of the camera.
    let start = rad * 2.0;
    let mut best = (0.0f32, 0.0f32);
    let mut pc: Vec<[f32; 3]> = Vec::with_capacity(pts.len());
    for k in 0..FIT_YAWS {
        let yaw = k as f32 * std::f32::consts::TAU / FIT_YAWS as f32;
        let (sy, cy) = yaw.sin_cos();
        let dir = [cp * sy, sp, cp * cy];
        let f = scale(dir, -1.0);
        let r = normalize(cross(f, UP));
        let u = cross(r, f);
        // Per point: view x, view y, and offset along the view axis from the centre.
        pc.clear();
        pc.extend(pts.iter().map(|p| [dot(*p, r), dot(*p, u), dot(*p, dir)]));
        let fits = |d: f32| {
            pc.iter().all(|p| {
                let zv = d - p[2];
                zv > 0.0
                    && (p[0] / (zv * tan_h) + off[0]).abs() <= FIT_NDC
                    && (p[1] / (zv * tan_v) + off[1]).abs() <= FIT_NDC
            })
        };
        let mut hi = start;
        let mut guard = 0;
        while !fits(hi) && guard < 64 {
            hi *= 2.0;
            guard += 1;
        }
        let mut lo = 0.0f32;
        for _ in 0..FIT_ITERS {
            let mid = 0.5 * (lo + hi);
            if fits(mid) {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        if hi > best.0 {
            best = (hi, yaw);
        }
    }
    best
}

fn det3(a: [[f32; 3]; 3]) -> f32 {
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
        + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
}

/// Solves m x = g for a 3x3 matrix by Cramer's rule. None if near singular.
fn solve3(m: [[f32; 3]; 3], g: V3) -> Option<V3> {
    let det = det3(m);
    if !(det.abs() > 1e-12) || !det.is_finite() {
        return None;
    }
    let mut out = [0.0f32; 3];
    for i in 0..3 {
        let mut mi = m;
        for r in 0..3 {
            mi[r][i] = g[r];
        }
        out[i] = det3(mi) / det;
    }
    Some(out)
}

/// Aim point (relative to the scene centre) that centres the projected fit
/// bounding box on screen, before any view offset. Gauss-Newton on the NDC centre
/// of each of the FIT_YAWS yaws, moving one world-space aim for all of them, so
/// the aim does not drift with yaw.
fn centre_aim(fit_pts: &[V3], center: V3, w: f32, h: f32, pitch: f32) -> V3 {
    let tan_v = (FOV_Y_DEG * 0.5).to_radians().tan();
    let tan_h = tan_v * (w / h);
    let mut aim: V3 = [0.0; 3];
    for _ in 0..AIM_ITERS {
        let target = add(center, aim);
        let rel: Vec<V3> = fit_pts.iter().map(|p| sub(*p, aim)).collect();
        let (dist, _) = fit_distance(&rel, w, h, pitch, [0.0, 0.0]);
        let mut m = [[0.0f32; 3]; 3];
        let mut g = [0.0f32; 3];
        for k in 0..FIT_YAWS {
            let yaw = k as f32 * std::f32::consts::TAU / FIT_YAWS as f32;
            let cam = make_cam(target, dist, w, h, yaw, pitch, [0.0, 0.0]);
            let (mut lo_x, mut hi_x, mut lo_y, mut hi_y) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
            for p in fit_pts {
                let s = cam.screen(cam.view(&add(*p, center)));
                let nx = s[0] / w * 2.0 - 1.0;
                let ny = 1.0 - s[1] / h * 2.0;
                lo_x = lo_x.min(nx);
                hi_x = hi_x.max(nx);
                lo_y = lo_y.min(ny);
                hi_y = hi_y.max(ny);
            }
            let (cx, cy) = (0.5 * (lo_x + hi_x), 0.5 * (lo_y + hi_y));
            // d(NDC) / d(aim) for a world-space aim shift, at the view distance.
            let jx = scale(cam.r, -1.0 / (dist * tan_h));
            let jy = scale(cam.u, -1.0 / (dist * tan_v));
            for i in 0..3 {
                for j in 0..3 {
                    m[i][j] += jx[i] * jx[j] + jy[i] * jy[j];
                }
                g[i] += cx * jx[i] + cy * jy[i];
            }
        }
        for (i, row) in m.iter_mut().enumerate() {
            row[i] += AIM_RIDGE;
        }
        let Some(step) = solve3(m, g) else { break };
        aim = sub(aim, step);
        if dot(step, step) < 1e-10 {
            break;
        }
    }
    aim
}

/// Borrowed render targets, split out of `City` so the quads can be read at
/// the same time.
struct Target<'a> {
    w: usize,
    h: usize,
    pixels: &'a mut [u8],
    depth: &'a mut [f32],
    ids: &'a mut [i32],
}

#[inline]
fn is_top_left(a: V3, b: V3) -> bool {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    dy < 0.0 || (dy == 0.0 && dx > 0.0)
}

#[inline]
fn inside(w: f32, top_left: bool) -> bool {
    w > 0.0 || (w == 0.0 && top_left)
}

/// Rasterizes one screen-space triangle. `a`, `b`, `c` are (x, y, 1/depth).
/// Orientation does not matter; top-left fill rule; z-test uses 1/depth
/// (larger is closer).
fn draw_tri(t: &mut Target, a: V3, b: V3, c: V3, rgb: [u8; 3], id: i32) {
    let mut area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if !area.is_finite() || area == 0.0 {
        return;
    }
    let (b, c) = if area < 0.0 { (c, b) } else { (b, c) };
    area = area.abs();

    let fw = t.w as f32;
    let fh = t.h as f32;
    let minx = a[0].min(b[0]).min(c[0]).max(0.0);
    let maxx = a[0].max(b[0]).max(c[0]).min(fw - 1.0);
    let miny = a[1].min(b[1]).min(c[1]).max(0.0);
    let maxy = a[1].max(b[1]).max(c[1]).min(fh - 1.0);
    if !(minx <= maxx && miny <= maxy) {
        return;
    }
    let x0 = minx.floor() as usize;
    let x1 = (maxx.ceil() as usize).min(t.w - 1);
    let y0 = miny.floor() as usize;
    let y1 = (maxy.ceil() as usize).min(t.h - 1);

    let tl_ab = is_top_left(a, b);
    let tl_bc = is_top_left(b, c);
    let tl_ca = is_top_left(c, a);
    let inv_area = 1.0 / area;
    let (eab_x, eab_y) = (b[0] - a[0], b[1] - a[1]);
    let (ebc_x, ebc_y) = (c[0] - b[0], c[1] - b[1]);
    let (eca_x, eca_y) = (a[0] - c[0], a[1] - c[1]);

    // Edge functions. Each equals the barycentric weight of the opposite
    // vertex times the triangle area. They are evaluated at the first pixel
    // centre and then stepped: +1 in x subtracts the edge's dy, +1 in y adds
    // its dx.
    let span = x1 - x0 + 1;
    let px0 = x0 as f32 + 0.5;
    let py0 = y0 as f32 + 0.5;
    let mut row_wc = eab_x * (py0 - a[1]) - eab_y * (px0 - a[0]);
    let mut row_wa = ebc_x * (py0 - b[1]) - ebc_y * (px0 - b[0]);
    let mut row_wb = eca_x * (py0 - c[1]) - eca_y * (px0 - c[0]);
    for y in y0..=y1 {
        let base = y * t.w + x0;
        let depth = &mut t.depth[base..base + span];
        let ids = &mut t.ids[base..base + span];
        let pix = &mut t.pixels[base * 4..(base + span) * 4];
        let (mut wc, mut wa, mut wb) = (row_wc, row_wa, row_wb);
        for i in 0..span {
            // Non-short-circuit `&`: one predictable branch per pixel.
            let covered = inside(wc, tl_ab) & inside(wa, tl_bc) & inside(wb, tl_ca);
            if covered {
                let iz = (wa * a[2] + wb * b[2] + wc * c[2]) * inv_area;
                if iz > depth[i] {
                    depth[i] = iz;
                    ids[i] = id;
                    let p = i * 4;
                    pix[p] = rgb[0];
                    pix[p + 1] = rgb[1];
                    pix[p + 2] = rgb[2];
                    pix[p + 3] = 255;
                }
            }
            wc -= eab_y;
            wa -= ebc_y;
            wb -= eca_y;
        }
        row_wc += eab_x;
        row_wa += ebc_x;
        row_wb += eca_x;
    }
}

/// Clips a convex polygon (view space) against the near plane z > `near`.
/// Writes up to 8 vertices into `out` and returns how many.
fn clip_near(src: &[V3], near: f32, out: &mut [V3; 8]) -> usize {
    let m = src.len();
    let mut n = 0;
    for i in 0..m {
        let a = src[i];
        let b = src[(i + 1) % m];
        let ina = a[2] > near;
        let inb = b[2] > near;
        if ina {
            out[n] = a;
            n += 1;
        }
        if ina != inb {
            let t = (near - a[2]) / (b[2] - a[2]);
            out[n] = add(a, scale(sub(b, a), t));
            n += 1;
        }
    }
    n
}

fn draw_quad(t: &mut Target, cam: &Cam, v: &[V3; 4], n: V3, rgb: [u8; 3], id: i32) {
    // Back-face culling against the eye.
    if dot(n, sub(cam.eye, v[0])) <= 0.0 {
        return;
    }
    let vs = [cam.view(&v[0]), cam.view(&v[1]), cam.view(&v[2]), cam.view(&v[3])];
    let mut clipped = [[0.0f32; 3]; 8];
    let m = clip_near(&vs, cam.near, &mut clipped);
    if m < 3 {
        return;
    }
    let mut s = [[0.0f32; 3]; 8];
    for i in 0..m {
        s[i] = cam.screen(clipped[i]);
    }
    for i in 1..m - 1 {
        draw_tri(t, s[0], s[i], s[i + 1], rgb, id);
    }
}

/// Screen bounds [x0, y0, x1, y1] of one tower box (footprint at `p`, given
/// height), clipped to the viewport. None if nothing of it is on screen.
fn tower_bounds(cam: &Cam, p: &Placed, height: f32) -> Option<[f32; 4]> {
    // Corner index bit layout: 1 = +x, 2 = +y (top), 4 = +z.
    const FACES: [[usize; 4]; 5] = [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6], [0, 4, 7, 3], [3, 2, 6, 7]];
    let half = FOOTPRINT * 0.5;
    let (x0, x1) = (p.cx - half, p.cx + half);
    let (z0, z1) = (p.cz - half, p.cz + half);
    let c: [V3; 8] = [
        [x0, 0.0, z0],
        [x1, 0.0, z0],
        [x1, height, z0],
        [x0, height, z0],
        [x0, 0.0, z1],
        [x1, 0.0, z1],
        [x1, height, z1],
        [x0, height, z1],
    ];
    let (mut lo_x, mut lo_y) = (f32::MAX, f32::MAX);
    let (mut hi_x, mut hi_y) = (f32::MIN, f32::MIN);
    for face in &FACES {
        let vs = [cam.view(&c[face[0]]), cam.view(&c[face[1]]), cam.view(&c[face[2]]), cam.view(&c[face[3]])];
        let mut clipped = [[0.0f32; 3]; 8];
        let m = clip_near(&vs, cam.near, &mut clipped);
        for s in clipped.iter().take(m) {
            let p = cam.screen(*s);
            lo_x = lo_x.min(p[0]);
            lo_y = lo_y.min(p[1]);
            hi_x = hi_x.max(p[0]);
            hi_y = hi_y.max(p[1]);
        }
    }
    if !(lo_x <= hi_x && lo_y <= hi_y) {
        return None;
    }
    let x0 = lo_x.max(0.0);
    let y0 = lo_y.max(0.0);
    let x1 = hi_x.min(cam.w);
    let y1 = hi_y.min(cam.h);
    if x1 <= x0 || y1 <= y0 {
        None
    } else {
        Some([x0, y0, x1, y1])
    }
}

/// Blends pixels whose id differs from their right or bottom neighbour toward
/// the edge colour.
fn outline(t: &mut Target, edge: [u8; 3]) {
    // Integer blend: 166/256 = 0.648 of the pixel, 90/256 = 0.352 of the edge.
    const KEEP: u32 = 166;
    const MIX: u32 = 256 - KEEP;
    debug_assert!((MIX as f32 / 256.0 - EDGE_MIX).abs() < 0.01);
    let w = t.w;
    let h = t.h;
    if w == 0 || h == 0 {
        return;
    }
    let (er, eg, eb) = (edge[0] as u32 * MIX + 128, edge[1] as u32 * MIX + 128, edge[2] as u32 * MIX + 128);
    for y in 0..h {
        let ids = &t.ids[y * w..(y + 1) * w];
        let below = if y + 1 < h { Some(&t.ids[(y + 1) * w..(y + 2) * w]) } else { None };
        let px = &mut t.pixels[y * w * 4..(y + 1) * w * 4];
        for x in 0..w {
            let id = ids[x];
            let right_differs = x + 1 < w && ids[x + 1] != id;
            let below_differs = match below {
                Some(b) => b[x] != id,
                None => false,
            };
            if right_differs | below_differs {
                let p = x * 4;
                px[p] = ((px[p] as u32 * KEEP + er) >> 8) as u8;
                px[p + 1] = ((px[p + 1] as u32 * KEEP + eg) >> 8) as u8;
                px[p + 2] = ((px[p + 2] as u32 * KEEP + eb) >> 8) as u8;
            }
        }
    }
}

/// Paints a FOCUS_RING_PX-wide ring of the edge colour just inside the
/// silhouette of the focused tower. `rect` is its screen bounds. Requires a
/// non-empty target.
fn focus_ring(t: &mut Target, rect: [f32; 4], focus: i32, edge: [u8; 3]) {
    let w = t.w as isize;
    let h = t.h as isize;
    let x0 = (rect[0].floor() as isize).clamp(0, w - 1);
    let y0 = (rect[1].floor() as isize).clamp(0, h - 1);
    let x1 = (rect[2].ceil() as isize - 1).clamp(0, w - 1);
    let y1 = (rect[3].ceil() as isize - 1).clamp(0, h - 1);
    for y in y0..=y1 {
        for x in x0..=x1 {
            let idx = (y * w + x) as usize;
            if t.ids[idx] != focus {
                continue;
            }
            let mut boundary = false;
            'scan: for dy in -FOCUS_RING_PX..=FOCUS_RING_PX {
                for dx in -FOCUS_RING_PX..=FOCUS_RING_PX {
                    let (nx, ny) = (x + dx, y + dy);
                    if nx < 0 || ny < 0 || nx >= w || ny >= h {
                        continue;
                    }
                    if t.ids[(ny * w + nx) as usize] != focus {
                        boundary = true;
                        break 'scan;
                    }
                }
            }
            if boundary {
                let p = idx * 4;
                t.pixels[p] = edge[0];
                t.pixels[p + 1] = edge[1];
                t.pixels[p + 2] = edge[2];
                t.pixels[p + 3] = 255;
            }
        }
    }
}

/// Moves `c` the fraction `t` of the way toward `bg`.
#[inline]
fn mix_toward(c: [u8; 3], bg: [u8; 3], t: f32) -> [u8; 3] {
    let mut out = [0u8; 3];
    for k in 0..3 {
        let v = c[k] as f32 + (bg[k] as f32 - c[k] as f32) * t;
        out[k] = (v + 0.5).clamp(0.0, 255.0) as u8;
    }
    out
}

/// Colour of a quad after highlight and focus. Ground is never dimmed.
/// `highlight` is 0..=4 and `focus` is -1 or a valid file index.
#[inline]
fn quad_rgb(q: &Quad, bg: [u8; 3], highlight: u32, focus: i32) -> [u8; 3] {
    if q.id < 0 {
        return q.rgb;
    }
    let mut c = q.rgb;
    if focus >= 0 && q.id != focus {
        c = mix_toward(c, bg, FOCUS_DIM);
    }
    if highlight >= 1 && (highlight as usize) <= SEG_SLOTS.len() && q.slot != SEG_SLOTS[highlight as usize - 1] {
        c = mix_toward(c, bg, HIGHLIGHT_DIM);
    }
    c
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

fn dim(v: f64) -> usize {
    if v.is_finite() && v >= 1.0 {
        v.min(MAX_DIM) as usize
    } else {
        0
    }
}

/// Clamps a requested size. Anything that would exceed `MAX_PIXELS` becomes 0x0.
fn clamp_dims(width: f64, height: f64) -> (usize, usize) {
    let w = dim(width);
    let h = dim(height);
    if w == 0 || h == 0 || w.saturating_mul(h) > MAX_PIXELS {
        (0, 0)
    } else {
        (w, h)
    }
}

#[wasm_bindgen]
pub struct City {
    width: usize,
    height: usize,
    pixels: Vec<u8>,
    depth: Vec<f32>,
    ids: Vec<i32>,
    quads: Vec<Quad>,
    towers: Vec<Placed>,
    palette: [[u8; 3]; 7],
    file_count: usize,
    center: V3,
    fit_pts: Vec<V3>,
    zoom: f32,
    offset: [f32; 2],
    grow: f32,
    highlight: u32,
    focus: i32,
    /// Screen bounds per file index, from the last render.
    rects: Vec<[f32; 4]>,
    /// Cached auto-fit distance, and the (width, height, pitch) it was made for.
    fit_dist: f32,
    fit_key: Option<(usize, usize, f32, [f32; 2])>,
    /// Aim point relative to the scene centre; centres the projected city on screen.
    aim: V3,
    aim_key: Option<(usize, usize, f32)>,
    /// Yaw at which the fit binds. Read by tests only.
    #[cfg_attr(not(test), allow(dead_code))]
    fit_yaw: f32,
}

impl City {
    fn allocate(&mut self, w: usize, h: usize) {
        let n = w * h;
        self.width = w;
        self.height = h;
        self.pixels = vec![0u8; n * 4];
        self.depth = vec![0.0f32; n];
        self.ids = vec![-1i32; n];
    }

    /// Aim and auto-fit distance for the current size, pitch and view offset. The
    /// aim depends on size and pitch only, so it is fixed across yaw and offset.
    /// The fit depends on all three. Each is recomputed only when its key changes
    /// (pitch by more than FIT_PITCH_TOL).
    fn refit(&mut self, pitch: f32) -> f32 {
        let (w, h) = (self.width, self.height);
        let aim_stale = match self.aim_key {
            Some((kw, kh, kp)) => kw != w || kh != h || (pitch - kp).abs() > FIT_PITCH_TOL,
            None => true,
        };
        if aim_stale {
            self.aim = centre_aim(&self.fit_pts, self.center, w as f32, h as f32, pitch);
            self.aim_key = Some((w, h, pitch));
            self.fit_key = None;
        }
        let fit_stale = match self.fit_key {
            Some((kw, kh, kp, ko)) => {
                kw != w || kh != h || (pitch - kp).abs() > FIT_PITCH_TOL || ko != self.offset
            }
            None => true,
        };
        if fit_stale {
            let rel: Vec<V3> = self.fit_pts.iter().map(|p| sub(*p, self.aim)).collect();
            let (dist, yaw) = fit_distance(&rel, w as f32, h as f32, pitch, self.offset);
            self.fit_dist = dist;
            self.fit_yaw = yaw;
            self.fit_key = Some((w, h, pitch, self.offset));
        }
        self.fit_dist
    }

    /// Camera for the current size, zoom and view offset.
    fn camera(&mut self, yaw: f32, pitch: f32) -> Cam {
        let dist = self.refit(pitch) / self.zoom;
        make_cam(
            add(self.center, self.aim),
            dist,
            self.width as f32,
            self.height as f32,
            yaw,
            pitch,
            self.offset,
        )
    }
}

#[wasm_bindgen]
impl City {
    /// `data`: 5 floats per file [lines, agent, modified, human, unknown].
    /// `palette`: 7 RGBA colours (28 bytes): bg, ground, agent, modified, human, unknown, edge.
    #[wasm_bindgen(constructor)]
    pub fn new(width: f64, height: f64, data: &[f32], palette: &[u8]) -> City {
        let recs = parse_data(data);
        let lay = layout(&recs);
        let center = scene_center(&lay);
        let fit_pts: Vec<V3> = fit_points(&lay).into_iter().map(|p| sub(p, center)).collect();
        let light = normalize(LIGHT_DIR);
        let mut quads = build_quads(&lay, &recs, light);
        let pal = parse_palette(palette);
        refresh_colors(&mut quads, &pal);
        let (w, h) = clamp_dims(width, height);
        let file_count = recs.len();
        let mut city = City {
            width: 0,
            height: 0,
            pixels: Vec::new(),
            depth: Vec::new(),
            ids: Vec::new(),
            quads,
            towers: lay.placed,
            palette: pal,
            file_count,
            center,
            fit_pts,
            zoom: 1.0,
            offset: [0.0, 0.0],
            grow: 1.0,
            highlight: 0,
            focus: -1,
            rects: vec![[0.0; 4]; file_count],
            fit_dist: 0.0,
            fit_key: None,
            fit_yaw: 0.0,
            aim: [0.0; 3],
            aim_key: None,
        };
        city.allocate(w, h);
        city
    }

    /// Reallocates the pixel, depth and id buffers.
    pub fn resize(&mut self, width: f64, height: f64) {
        let (w, h) = clamp_dims(width, height);
        self.allocate(w, h);
    }

    /// Replaces the palette (28 bytes). Ignored if shorter than 28 bytes.
    pub fn set_palette(&mut self, palette: &[u8]) {
        if palette.len() < PALETTE_BYTES {
            return;
        }
        self.palette = parse_palette(palette);
        refresh_colors(&mut self.quads, &self.palette);
    }

    /// Zoom factor. 1 is the auto-fit; larger is closer. Clamped to 0.3..4.
    pub fn set_zoom(&mut self, z: f32) {
        self.zoom = if z.is_nan() { 1.0 } else { z.clamp(ZOOM_MIN, ZOOM_MAX) };
    }

    /// Shifts the projected scene by (dx, dy) in NDC units, after projection.
    /// Each component is clamped to -0.9..0.9.
    pub fn set_view_offset(&mut self, dx: f32, dy: f32) {
        let clean = |v: f32| if v.is_nan() { 0.0 } else { v.clamp(-0.9, 0.9) };
        self.offset = [clean(dx), clean(dy)];
    }

    /// Scales tower heights: 0 draws only the ground, 1 is full height.
    pub fn set_grow(&mut self, t: f32) {
        self.grow = if t.is_nan() { 1.0 } else { t.clamp(0.0, 1.0) };
    }

    /// 0 none, 1 agent, 2 modified, 3 human, 4 unknown. Other roles fade.
    /// Unknown modes are treated as 0.
    pub fn set_highlight(&mut self, mode: u32) {
        self.highlight = if mode <= 4 { mode } else { 0 };
    }

    /// Focuses one file (-1 for none). Other towers fade and the focused one
    /// gets an outline. Out-of-range indices count as -1.
    pub fn set_focus(&mut self, index: i32) {
        self.focus = if index >= 0 && (index as usize) < self.file_count {
            index
        } else {
            -1
        };
    }

    /// Screen bounds [x0, y0, x1, y1] of a file's tower in the last render.
    /// [0, 0, 0, 0] if it is not visible or the index is out of range.
    pub fn tower_rect(&self, index: i32) -> Vec<f32> {
        if index < 0 {
            return vec![0.0; 4];
        }
        match self.rects.get(index as usize) {
            Some(r) => r.to_vec(),
            None => vec![0.0; 4],
        }
    }

    /// Clears to the background and draws the scene. `yaw` and `pitch` are in
    /// radians; pitch is clamped to [0.15, 1.2].
    pub fn render(&mut self, yaw: f32, pitch: f32) {
        let bg = self.palette[SLOT_BG];
        for px in self.pixels.chunks_exact_mut(4) {
            px[0] = bg[0];
            px[1] = bg[1];
            px[2] = bg[2];
            px[3] = 255;
        }
        self.depth.fill(0.0);
        self.ids.fill(-1);
        self.rects.fill([0.0; 4]);
        if self.width == 0 || self.height == 0 || self.quads.is_empty() {
            return;
        }
        let yaw = if yaw.is_finite() { yaw } else { 0.0 };
        let pitch = if pitch.is_finite() {
            pitch.clamp(PITCH_MIN, PITCH_MAX)
        } else {
            PITCH_DEFAULT
        };
        let cam = self.camera(yaw, pitch);
        let grow = self.grow;
        let highlight = self.highlight;
        let focus = self.focus;
        let edge = self.palette[SLOT_EDGE];

        if grow > 0.0 {
            for p in &self.towers {
                if let Some(r) = tower_bounds(&cam, p, p.height * grow) {
                    self.rects[p.file] = r;
                }
            }
        }

        let mut t = Target {
            w: self.width,
            h: self.height,
            pixels: &mut self.pixels,
            depth: &mut self.depth,
            ids: &mut self.ids,
        };
        for q in &self.quads {
            // At grow 0 the towers collapse to nothing, so skip them outright.
            if q.id >= 0 && grow <= 0.0 {
                continue;
            }
            let mut v = q.v;
            for p in v.iter_mut() {
                p[1] *= grow;
            }
            let rgb = quad_rgb(q, bg, highlight, focus);
            draw_quad(&mut t, &cam, &v, q.n, rgb, q.id);
        }
        outline(&mut t, edge);
        if focus >= 0 && grow > 0.0 {
            let r = self.rects[focus as usize];
            if r[2] > r[0] && r[3] > r[1] {
                focus_ring(&mut t, r, focus, edge);
            }
        }
    }

    /// Address of the RGBA8 buffer in wasm memory (width * height * 4 bytes).
    pub fn pixels_ptr(&self) -> usize {
        self.pixels.as_ptr() as usize
    }

    pub fn pixels_len(&self) -> usize {
        self.pixels.len()
    }

    /// File index under the pixel from the last render, or -1 for ground,
    /// background or out-of-range coordinates.
    pub fn pick(&self, x: i32, y: i32) -> i32 {
        if x < 0 || y < 0 {
            return -1;
        }
        let (x, y) = (x as usize, y as usize);
        if x >= self.width || y >= self.height {
            return -1;
        }
        self.ids[y * self.width + x]
    }

    pub fn file_count(&self) -> usize {
        self.file_count
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    const BG: [u8; 3] = [0xf5, 0xf6, 0xf4];

    /// Deterministic pseudo-random floats in [0, 1).
    fn rng(seed: &mut u32) -> f32 {
        *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (*seed >> 8) as f32 / (1u32 << 24) as f32
    }

    /// Builds the flat data array: [lines, agent, modified, human, unknown] per file.
    fn make_data(n: usize, seed: &mut u32) -> Vec<f32> {
        let mut out = Vec::with_capacity(n * 5);
        for _ in 0..n {
            let lines = 1.0 + (rng(seed) * 1000.0).floor();
            let agent = (rng(seed) * lines).floor();
            let modified = (rng(seed) * (lines - agent)).floor();
            let human = (rng(seed) * (lines - agent - modified)).floor();
            let unknown = lines - agent - modified - human;
            out.extend_from_slice(&[lines, agent, modified, human, unknown]);
        }
        out
    }

    fn pixel(buf: &[u8], w: usize, x: usize, y: usize) -> [u8; 4] {
        let i = (y * w + x) * 4;
        [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
    }

    /// Inclusive bounds of the pixels that differ from the background.
    fn colored_bbox(buf: &[u8], w: usize, h: usize) -> Option<(usize, usize, usize, usize)> {
        let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0usize, 0usize);
        let mut any = false;
        for y in 0..h {
            for x in 0..w {
                let p = pixel(buf, w, x, y);
                if p[..3] != BG[..] {
                    any = true;
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x);
                    y1 = y1.max(y);
                }
            }
        }
        if any {
            Some((x0, y0, x1, y1))
        } else {
            None
        }
    }

    fn dist_to_bg(p: [u8; 4]) -> i32 {
        (0..3).map(|k| (p[k] as i32 - BG[k] as i32).abs()).sum()
    }

    #[test]
    fn layout_footprints_do_not_overlap() {
        let mut seed = 7;
        let recs = parse_data(&make_data(37, &mut seed));
        let lay = layout(&recs);
        assert_eq!(lay.placed.len(), 37);
        // Each file appears exactly once.
        let mut seen = vec![false; 37];
        for p in &lay.placed {
            assert!(!seen[p.file]);
            seen[p.file] = true;
        }
        for i in 0..lay.placed.len() {
            for j in (i + 1)..lay.placed.len() {
                let a = lay.placed[i];
                let b = lay.placed[j];
                let dx = (a.cx - b.cx).abs();
                let dz = (a.cz - b.cz).abs();
                assert!(
                    dx >= FOOTPRINT + GAP - 1e-4 || dz >= FOOTPRINT + GAP - 1e-4,
                    "towers {} and {} overlap or touch: dx={dx} dz={dz}",
                    a.file,
                    b.file
                );
            }
        }
        // Grid is centred on the origin.
        let (min_x, max_x) = lay
            .placed
            .iter()
            .fold((f32::MAX, f32::MIN), |(lo, hi), p| (lo.min(p.cx), hi.max(p.cx)));
        assert!((min_x + max_x).abs() < 1e-4);
        // Tallest file sits at the first grid cell.
        assert_eq!(lay.placed[0].cx, -lay.half_x + FOOTPRINT * 0.5);
    }

    #[test]
    fn projection_of_scene_centre_hits_screen_centre() {
        let mut seed = 3;
        let data = make_data(12, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        for &(yaw, pitch) in &[(0.0f32, 0.15f32), (0.7, 0.5), (-2.4, 1.2)] {
            let cam = city.camera(yaw, pitch);
            let p = cam.project(&add(city.center, city.aim)).expect("aim must be in front");
            assert!((p[0] - 200.0).abs() < 0.5, "sx = {}", p[0]);
            assert!((p[1] - 150.0).abs() < 0.5, "sy = {}", p[1]);
        }
    }

    #[test]
    fn single_file_colours_centre_pixel_and_picks_zero() {
        let mut city = City::new(64.0, 64.0, &[100.0, 60.0, 20.0, 10.0, 10.0], &[]);
        city.render(0.4, 0.6);
        let bg = [0xf5, 0xf6, 0xf4, 255];
        let buf = unsafe { std::slice::from_raw_parts(city.pixels_ptr() as *const u8, city.pixels_len()) };
        let c = pixel(buf, 64, 32, 32);
        assert_ne!(c, bg);
        assert_eq!(c[3], 255);
        assert_eq!(city.pick(32, 32), 0);
        assert_eq!(city.pick(-1, 0), -1);
        assert_eq!(city.pick(64, 0), -1);
        assert_eq!(city.file_count(), 1);
    }

    #[test]
    fn empty_data_renders_only_background() {
        let mut city = City::new(32.0, 32.0, &[], &[]);
        city.render(0.3, 0.5);
        let buf = unsafe { std::slice::from_raw_parts(city.pixels_ptr() as *const u8, city.pixels_len()) };
        assert_eq!(buf.len(), 32 * 32 * 4);
        for px in buf.chunks_exact(4) {
            assert_eq!(px, &[0xf5, 0xf6, 0xf4, 255]);
        }
        assert_eq!(city.pick(16, 16), -1);
    }

    #[test]
    fn segments_stack_unknown_human_modified_agent() {
        // counts order: agent, modified, human, unknown
        let segs = stack_segments([3.0, 2.0, 1.0, 4.0], 2.0);
        let slots: Vec<usize> = segs.iter().map(|s| s.slot).collect();
        assert_eq!(slots, vec![SLOT_UNKNOWN, SLOT_HUMAN, SLOT_MODIFIED, SLOT_AGENT]);
        assert_eq!(segs[0].y0, 0.0);
        for w in segs.windows(2) {
            assert!((w[0].y1 - w[1].y0).abs() < 1e-6);
            assert!(w[0].y1 > w[0].y0);
        }
        assert!((segs.last().unwrap().y1 - 2.0).abs() < 1e-6);
        // Zero bands are skipped.
        let segs = stack_segments([0.0, 5.0, 0.0, 0.0], 1.0);
        assert_eq!(segs, vec![Seg { slot: SLOT_MODIFIED, y0: 0.0, y1: 1.0 }]);
        // All zero: one unknown band.
        let segs = stack_segments([0.0; 4], 1.0);
        assert_eq!(segs, vec![Seg { slot: SLOT_UNKNOWN, y0: 0.0, y1: 1.0 }]);
    }

    /// Largest |NDC| over the fit points for this camera, view offset included.
    fn fit_points_ndc(city: &mut City, yaw: f32, pitch: f32) -> f32 {
        let cam = city.camera(yaw, pitch);
        let (w, h) = (city.width as f32, city.height as f32);
        let center = city.center;
        let mut worst = 0.0f32;
        for p in city.fit_pts.clone() {
            let s = cam.project(&add(p, center)).expect("fit point in front of the camera");
            worst = worst.max((s[0] / w * 2.0 - 1.0).abs()).max((1.0 - s[1] / h * 2.0).abs());
        }
        worst
    }

    #[test]
    fn tight_fit_puts_fit_points_at_the_target_for_every_yaw() {
        let mut seed = 21;
        let data = make_data(40, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        let mut peak = 0.0f32;
        for k in 0..FIT_YAWS {
            let yaw = k as f32 * std::f32::consts::TAU / FIT_YAWS as f32;
            let worst = fit_points_ndc(&mut city, yaw, 0.6);
            assert!(worst <= FIT_NDC + 1e-3, "yaw {yaw}: fit point at {worst}");
            peak = peak.max(worst);
        }
        assert!(peak >= FIT_NDC - 0.01, "peak fit-point NDC {peak}");
    }

    #[test]
    fn binding_yaw_fills_at_least_85_percent_of_the_frame() {
        let mut seed = 21;
        let data = make_data(40, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        city.render(0.0, 0.6);
        let yaw = city.fit_yaw;
        city.render(yaw, 0.6);
        let (x0, y0, x1, y1) = colored_bbox(&city.pixels, 400, 300).expect("something drawn");
        let (sw, sh) = (x1 - x0 + 1, y1 - y0 + 1);
        assert!(sw * 100 >= 400 * 85 || sh * 100 >= 300 * 85, "binding yaw {yaw}: span {sw}x{sh}");
    }

    #[test]
    fn view_offset_city_stays_on_canvas() {
        let mut seed = 21;
        let data = make_data(40, &mut seed);
        let (w, h) = (400usize, 300usize);
        let mut city = City::new(w as f64, h as f64, &data, &[]);
        city.set_view_offset(0.28, 0.0);
        for k in 0..FIT_YAWS {
            let yaw = k as f32 * std::f32::consts::TAU / FIT_YAWS as f32;
            city.render(yaw, 0.6);
            assert!(colored_bbox(&city.pixels, w, h).is_some());
            for y in 0..h {
                let first = pixel(&city.pixels, w, 0, y);
                let last = pixel(&city.pixels, w, w - 1, y);
                assert!(first[..3] == BG[..], "yaw {yaw}: colour in first column, row {y}");
                assert!(last[..3] == BG[..], "yaw {yaw}: colour in last column, row {y}");
            }
        }
    }

    #[test]
    fn fit_stays_constant_while_yaw_changes() {
        let mut seed = 21;
        let data = make_data(40, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        city.render(0.0, 0.6);
        let d0 = city.fit_dist;
        for k in 1..16 {
            city.render(k as f32 * 0.4, 0.6);
            assert_eq!(city.fit_dist, d0);
        }
    }

    #[test]
    fn fit_is_cached_until_pitch_moves_by_more_than_tolerance() {
        let mut seed = 4;
        let data = make_data(20, &mut seed);
        let mut city = City::new(320.0, 240.0, &data, &[]);
        city.render(0.0, 0.6);
        let f0 = city.fit_dist;
        city.render(0.9, 0.61);
        assert_eq!(city.fit_dist, f0);
        city.render(0.9, 0.7);
        assert_ne!(city.fit_dist, f0);
    }

    #[test]
    fn grow_zero_draws_only_ground_and_background() {
        let mut seed = 5;
        let data = make_data(25, &mut seed);
        let mut city = City::new(200.0, 150.0, &data, &[]);
        city.set_grow(0.0);
        city.render(0.7, 0.6);
        let mut colours = std::collections::BTreeSet::new();
        for px in city.pixels.chunks_exact(4) {
            if px[..3] != BG[..] {
                colours.insert([px[0], px[1], px[2]]);
            }
        }
        assert_eq!(colours.len(), 1, "non-background colours: {colours:?}");
        assert!(city.ids.iter().all(|&i| i == -1), "no tower should be drawn");

        city.set_grow(1.0);
        city.render(0.7, 0.6);
        assert!(city.ids.iter().any(|&i| i >= 0));
    }

    #[test]
    fn focus_dims_other_towers_and_keeps_the_focused_one() {
        let mut seed = 11;
        let data = make_data(20, &mut seed);
        let (w, h) = (400usize, 300usize);
        let mut city = City::new(w as f64, h as f64, &data, &[]);
        city.render(0.6, 0.6);
        let base = city.pixels.clone();

        // Towers whose centre pixel belongs to them in the unfocused frame.
        let mut vis: Vec<(i32, (usize, usize))> = Vec::new();
        for i in 0..20 {
            let r = city.tower_rect(i);
            if r[2] > r[0] && r[3] > r[1] {
                let (cx, cy) = (((r[0] + r[2]) * 0.5) as usize, ((r[1] + r[3]) * 0.5) as usize);
                if city.pick(cx as i32, cy as i32) == i {
                    vis.push((i, (cx, cy)));
                }
            }
        }
        assert!(vis.len() >= 2, "need two visible towers, got {}", vis.len());
        let (fi, (fx, fy)) = vis[0];
        let (oi, (ox, oy)) = vis[1];

        let before = pixel(&base, w, ox, oy);
        city.set_focus(fi);
        city.render(0.6, 0.6);
        let after = city.pixels.clone();
        let dimmed = pixel(&after, w, ox, oy);
        assert_eq!(city.pick(ox as i32, oy as i32), oi);
        assert!(dist_to_bg(dimmed) < dist_to_bg(before), "{before:?} -> {dimmed:?}");
        // Expected: 55% of the way toward the background.
        for k in 0..3 {
            let want = before[k] as f32 + (BG[k] as f32 - before[k] as f32) * FOCUS_DIM;
            assert!((dimmed[k] as f32 - want).abs() <= 2.0, "channel {k}: {} vs {want}", dimmed[k]);
        }
        // The focused tower keeps its colour at its centre.
        assert_eq!(pixel(&after, w, fx, fy), pixel(&base, w, fx, fy));
        // Clearing focus restores the frame.
        city.set_focus(-1);
        city.render(0.6, 0.6);
        assert_eq!(city.pixels, base);
    }

    #[test]
    fn tower_rect_contains_projected_centre() {
        let mut seed = 8;
        let data = make_data(30, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        city.render(0.9, 0.7);
        let cam = city.camera(0.9, 0.7);
        let towers = city.towers.clone();
        let mut checked = 0;
        for p in towers {
            let r = city.tower_rect(p.file as i32);
            if r[2] <= r[0] {
                continue;
            }
            let c = cam.project(&[p.cx, p.height * 0.5, p.cz]).expect("centre in front");
            assert!(
                c[0] >= r[0] && c[0] <= r[2] && c[1] >= r[1] && c[1] <= r[3],
                "file {} centre {:?} outside rect {:?}",
                p.file,
                c,
                r
            );
            checked += 1;
        }
        assert!(checked > 5, "only {checked} visible towers");
        assert_eq!(city.tower_rect(-1), vec![0.0; 4]);
        assert_eq!(city.tower_rect(1_000_000), vec![0.0; 4]);
    }

    #[test]
    fn view_offset_shifts_scene_right_for_positive_dx() {
        let mut seed = 13;
        let data = make_data(30, &mut seed);
        let mut city = City::new(400.0, 300.0, &data, &[]);
        city.render(0.6, 0.6);
        let (x0, _, x1, _) = colored_bbox(&city.pixels, 400, 300).unwrap();
        city.set_view_offset(0.2, 0.0);
        city.render(0.6, 0.6);
        let (s0, _, s1, _) = colored_bbox(&city.pixels, 400, 300).unwrap();
        // Centre of the drawn city moves right; 0.2 NDC is 40 px at this width.
        assert!(s0 + s1 > x0 + x1 + 20, "bbox {x0}..{x1} -> {s0}..{s1}");
    }

    #[test]
    fn highlight_blends_other_roles_toward_background() {
        // One file, half agent and half human, so both roles are on screen.
        let data = [100.0, 50.0, 0.0, 50.0, 0.0];
        let mut city = City::new(120.0, 120.0, &data, &[]);
        city.render(0.5, 0.5);
        let base = city.pixels.clone();

        city.set_highlight(1);
        city.render(0.5, 0.5);
        let agent = city.pixels.clone();
        let changed = base.chunks_exact(4).zip(agent.chunks_exact(4)).filter(|(a, b)| a != b).count();
        let kept = base
            .chunks_exact(4)
            .zip(agent.chunks_exact(4))
            .filter(|(a, b)| a == b && a[..3] != BG[..])
            .count();
        assert!(changed > 0, "human band should fade");
        assert!(kept > 0, "agent band should stay");
        for (a, b) in base.chunks_exact(4).zip(agent.chunks_exact(4)) {
            if a != b {
                assert!(dist_to_bg([b[0], b[1], b[2], 255]) < dist_to_bg([a[0], a[1], a[2], 255]));
            }
        }

        // Unknown modes are treated as 0: the frame is the same as no highlight.
        city.set_highlight(9);
        city.render(0.5, 0.5);
        assert_eq!(city.pixels, base);
        assert_eq!(city.highlight, 0);
    }

    #[test]
    fn quad_colour_blends_match_the_spec_fractions() {
        let q = |slot, id| Quad {
            v: [[0.0; 3]; 4],
            n: UP,
            slot,
            shade: 1.0,
            id,
            rgb: [200, 100, 50],
        };
        let bg = [245, 246, 244];
        // highlight 1 (agent): human band fades 72% toward bg, agent band stays.
        assert_eq!(quad_rgb(&q(SLOT_HUMAN, 0), bg, 1, -1), [232, 205, 190]);
        assert_eq!(quad_rgb(&q(SLOT_AGENT, 0), bg, 1, -1), [200, 100, 50]);
        // Ground is never dimmed.
        assert_eq!(quad_rgb(&q(SLOT_GROUND, -1), bg, 1, 0), [200, 100, 50]);
        // Focus 3: other towers fade 55%, the focused one does not.
        assert_eq!(quad_rgb(&q(SLOT_AGENT, 3), bg, 0, 3), [200, 100, 50]);
        assert_eq!(quad_rgb(&q(SLOT_AGENT, 4), bg, 0, 3), [225, 180, 157]);
    }

    #[test]
    fn new_setters_survive_nan_and_infinity() {
        let mut seed = 2;
        let data = make_data(10, &mut seed);
        let mut city = City::new(120.0, 90.0, &data, &[]);
        let bad = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -1.0e30, 1.0e30];
        for &v in &bad {
            city.set_zoom(v);
            city.set_view_offset(v, v);
            city.set_grow(v);
            city.render(v, v);
            assert!(city.zoom.is_finite() && city.zoom >= ZOOM_MIN && city.zoom <= ZOOM_MAX);
            assert!(city.offset.iter().all(|o| o.is_finite() && o.abs() <= 1.0));
            assert!(city.grow.is_finite() && (0.0..=1.0).contains(&city.grow));
        }
        city.set_zoom(10.0);
        assert_eq!(city.zoom, ZOOM_MAX);
        city.set_zoom(0.01);
        assert_eq!(city.zoom, ZOOM_MIN);
        city.set_highlight(u32::MAX);
        assert_eq!(city.highlight, 0);
        city.set_focus(i32::MIN);
        assert_eq!(city.focus, -1);
        city.set_focus(i32::MAX);
        assert_eq!(city.focus, -1);
        city.set_focus(3);
        city.render(0.3, 0.4);
        for i in [i32::MIN, -1, 0, 10, i32::MAX] {
            assert_eq!(city.tower_rect(i).len(), 4);
        }
        assert_eq!(city.pixels_len(), 120 * 90 * 4);
    }

    #[test]
    fn hostile_input_does_not_panic() {
        let nan = f32::NAN;
        let data = [nan, -4.0, f32::INFINITY, 3.0, nan, 1.0, 2.0];
        let mut city = City::new(f64::NAN, -5.0, &data, &[1, 2]);
        city.render(f32::NAN, f32::INFINITY);
        assert_eq!(city.pixels_len(), 0);
        assert_eq!(city.pick(0, 0), -1);
        city.resize(0.0, 10.0);
        city.render(0.0, 0.0);
        city.resize(1e12, 1e12);
        assert_eq!(city.pixels_len(), 0);
        city.resize(40.0, 30.0);
        city.set_palette(&[1, 2, 3]);
        city.render(1.0, -3.0);
        assert_eq!(city.pixels_len(), 40 * 30 * 4);
        assert_eq!(City::new(10.0, 10.0, &[f32::NAN; 5], &[]).file_count(), 1);
    }

    /// Timing check, not a correctness test. Run with:
    /// cargo test --release bench_300_files -- --nocapture
    #[test]
    fn bench_300_files_1200x960() {
        let mut seed = 99;
        let data = make_data(300, &mut seed);
        let mut city = City::new(1200.0, 960.0, &data, &[]);
        city.render(0.5, 0.6); // warm-up
        // Report the fastest frame: robust to a busy machine.
        let frames = 30;
        let mut best = f64::MAX;
        for i in 0..frames {
            let start = std::time::Instant::now();
            city.render(0.5 + i as f32 * 0.05, 0.6);
            best = best.min(start.elapsed().as_secs_f64() * 1000.0);
        }
        println!(
            "codecity native render: best {:.3} ms/frame over {} frames (300 files, 1200x960, {} build)",
            best,
            frames,
            if cfg!(debug_assertions) { "debug" } else { "release" }
        );
        assert_eq!(city.pixels_len(), 1200 * 960 * 4);
    }
}
