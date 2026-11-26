"""Command line tool for the orders service."""

import argparse
import sys

from models import Order, load_orders, total_by_customer


def build_parser():
    parser = argparse.ArgumentParser(prog="orders")
    sub = parser.add_subparsers(dest="command", required=True)

    summarize = sub.add_parser("summarize", help="print totals per customer")
    summarize.add_argument("path", help="orders JSON file")
    summarize.add_argument("--min-total", type=float, default=0.0,
                           help="hide customers below this total")

    show = sub.add_parser("show", help="print one order")
    show.add_argument("path")
    show.add_argument("order_id", type=int)

    return parser


def format_text(totals, min_total):
    lines = []
    for customer, amount in sorted(totals.items()):
        if amount < min_total:
            continue
        lines.append(f"{customer:<20} {amount:>10.2f}")
    if not lines:
        lines.append("(no customers above threshold)")
    return "\n".join(lines)


def cmd_summarize(args):
    orders = load_orders(args.path)
    totals = total_by_customer(orders)
    print(format_text(totals, args.min_total))
    return 0


def cmd_show(args):
    orders = load_orders(args.path)
    match = next((o for o in orders if o.order_id == args.order_id), None)
    if match is None:
        print(f"order {args.order_id} not found", file=sys.stderr)
        return 1
    print(match.describe())
    return 0


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "summarize":
        return cmd_summarize(args)
    if args.command == "show":
        return cmd_show(args)
    parser.error("unknown command")
    return 2


if __name__ == "__main__":
    sys.exit(main())
