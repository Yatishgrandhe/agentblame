/**
 * Progress line for transcript scanning. Silent unless enabled (stderr is a TTY,
 * not --json) and scanning has run longer than `thresholdMs`, so fast runs
 * print nothing at all.
 */
export function progressReporter({ enabled = false, label = 'scanning transcripts', stream = process.stderr, thresholdMs = 1500 } = {}) {
  const start = Date.now();
  let total = 0, done = 0, shown = false, lastDraw = 0;
  const draw = (force) => {
    const now = Date.now();
    if (!shown) {
      if (now - start < thresholdMs) return;
      shown = true;
    }
    if (!force && now - lastDraw < 100) return;
    lastDraw = now;
    stream.write(`\r\x1b[2m${label} ${done}/${total}…\x1b[0m\x1b[K`);
  };
  return {
    add(n) { if (!enabled) return; total += n; draw(false); },
    tick() { if (!enabled) return; done++; draw(false); },
    finish() { if (enabled && shown) stream.write('\r\x1b[K'); },
  };
}
