"""Summaries built from ledger rows."""

import csv
from collections import defaultdict
from dataclasses import dataclass


@dataclass
class Row:
    date: str
    category: str
    amount: float


def load_rows(path):
    rows = []
    with open(path, newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        for raw in reader:
            rows.append(parse_row(raw))
    return rows


def parse_row(raw):
    date = raw.get("date", "").strip()
    category = (raw.get("category") or "uncategorized").strip().lower()
    amount = float(raw.get("amount", "0") or 0)
    return {"date": date, "category": category, "amount": amount}


def build_summary(rows, top=5):
    totals = defaultdict(float)
    for row in rows:
        totals[row["category"]] += row["amount"]
    ranked = sorted(totals.items(), key=lambda kv: kv[1], reverse=True)
    grand = sum(totals.values())
    return {
        "count": len(rows),
        "total": round(grand, 2),
        "categories": [{"name": k, "total": round(v, 2)} for k, v in ranked[:top]],
    }


def render_text(summary):
    lines = [f"rows: {summary['count']}", f"total: {summary['total']:.2f}"]
    for cat in summary["categories"]:
        lines.append(f"  {cat['name']:<16} {cat['total']:>10.2f}")
    return "\n".join(lines)


def monthly(rows):
    out = defaultdict(float)
    for row in rows:
        out[row["date"][:7]] += row["amount"]
    return dict(sorted(out.items()))


def largest(rows, n=3):
    return sorted(rows, key=lambda r: r["amount"], reverse=True)[:n]
