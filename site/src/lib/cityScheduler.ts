// One requestAnimationFrame loop shared by every CodeCity instance.
//
// A view is drawn only when all three hold: it is intersecting the viewport, it is
// dirty (something changed or it is still animating), and the tab is visible.
// Off-screen views are never drawn, and nothing runs while the tab is hidden.

export type FrameSource = {
  // Advances time-based state and draws. Return true to keep the view dirty for the next frame.
  frame(now: number): boolean;
};

export type ViewHandle = {
  // Marks the view dirty and makes sure the loop is running.
  request(): void;
  setVisible(visible: boolean): void;
  dispose(): void;
};

type Entry = { source: FrameSource; visible: boolean; dirty: boolean };

const entries = new Set<Entry>();
let raf = 0;
let listening = false;

function hasWork(): boolean {
  for (const e of entries) {
    if (e.visible && e.dirty) return true;
  }
  return false;
}

function arm() {
  if (raf !== 0 || document.hidden || !hasWork()) return;
  raf = requestAnimationFrame(tick);
}

function tick(now: number) {
  raf = 0;
  if (document.hidden) return;
  for (const e of entries) {
    if (!e.visible || !e.dirty) continue;
    e.dirty = false;
    if (e.source.frame(now)) e.dirty = true;
  }
  arm();
}

function onVisibilityChange() {
  if (!document.hidden) arm();
}

export function registerView(source: FrameSource): ViewHandle {
  if (!listening) {
    listening = true;
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  const entry: Entry = { source, visible: false, dirty: false };
  entries.add(entry);
  return {
    request() {
      entry.dirty = true;
      arm();
    },
    setVisible(visible) {
      entry.visible = visible;
      if (visible) arm();
    },
    dispose() {
      entries.delete(entry);
    },
  };
}
