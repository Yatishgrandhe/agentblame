"""Small helpers shared by the inventory modules."""

import re

_SKU_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{2,31}$")


def normalize_sku(raw):
    if not isinstance(raw, str):
        raise TypeError("sku must be a string")
    sku = raw.strip().upper().replace(" ", "-")
    if not _SKU_RE.match(sku):
        raise ValueError(f"invalid sku: {raw!r}")
    return sku


def parse_quantity(raw):
    if isinstance(raw, bool):
        raise TypeError("quantity cannot be a bool")
    if isinstance(raw, int):
        qty = raw
    elif isinstance(raw, str) and raw.strip().isdigit():
        qty = int(raw.strip())
    else:
        raise TypeError(f"quantity must be an int or digit string, got {raw!r}")
    if qty <= 0:
        raise ValueError("quantity must be positive")
    return qty


def chunks(items, size):
    for i in range(0, len(items), size):
        yield items[i:i + size]


def format_table(rows):
    if not rows:
        return "(empty)"
    widths = [max(len(str(r[i])) for r in rows) for i in range(len(rows[0]))]
    return "\n".join("  ".join(str(c).ljust(w) for c, w in zip(r, widths)) for r in rows)
