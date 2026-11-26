"""Command line entry point for the ledger tools."""

import argparse
import sys

from report import build_summary, render_text, load_rows


def build_parser():
    parser = argparse.ArgumentParser(prog="ledger", description="Summarize ledger CSV files.")
    sub = parser.add_subparsers(dest="command", required=True)

    convert = sub.add_parser("convert", help="convert a CSV file to normalized rows")
    convert.add_argument("path", help="input CSV file")
    convert.add_argument("--currency", default="USD", help="currency to report in")
    convert.add_argument("--out", default="-", help="output file, or - for stdout")

    stats = sub.add_parser("stats", help="print totals for a CSV file")
    stats.add_argument("path", help="input CSV file")
    stats.add_argument("--top", type=int, default=5, help="how many categories to list")
    stats.add_argument("--json", action="store_true", help="print JSON instead of text")

    return parser


def cmd_convert(args):
    rows = load_rows(args.path)
    text = "\n".join(f"{r['date']},{r['category']},{r['amount']:.2f}" for r in rows)
    if args.out == "-":
        print(text)
    else:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    return 0


def cmd_stats(args):
    rows = load_rows(args.path)
    summary = build_summary(rows, top=args.top)
    if args.json:
        import json
        print(json.dumps(summary, indent=2))
    else:
        print(render_text(summary))
    return 0


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    handlers = {"convert": cmd_convert, "stats": cmd_stats}
    try:
        return handlers[args.command](args)
    except FileNotFoundError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
