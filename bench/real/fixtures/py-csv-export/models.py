"""Order records and helpers."""

import json
from dataclasses import dataclass, field
from datetime import date
from typing import Dict, List


@dataclass
class Line:
    sku: str
    quantity: int
    unit_price: float

    @property
    def subtotal(self) -> float:
        return round(self.quantity * self.unit_price, 2)


@dataclass
class Order:
    order_id: int
    customer: str
    placed_on: date
    lines: List[Line] = field(default_factory=list)
    tax_rate: float = 0.0

    @property
    def total(self) -> float:
        base = sum(line.subtotal for line in self.lines)
        return round(base * (1 + self.tax_rate), 2)

    def describe(self) -> str:
        head = f"order {self.order_id} for {self.customer} on {self.placed_on.isoformat()}"
        body = [f"  {l.sku} x{l.quantity} @ {l.unit_price:.2f}" for l in self.lines]
        return "\n".join([head, *body, f"  total {self.total:.2f}"])


def parse_order(raw: dict) -> Order:
    lines = [Line(l["sku"], int(l["qty"]), float(l["price"])) for l in raw.get("lines", [])]
    return Order(
        order_id=int(raw["id"]),
        customer=raw.get("customer", "unknown").strip(),
        placed_on=date.fromisoformat(raw["placed_on"]),
        lines=lines,
        tax_rate=float(raw.get("tax_rate", 0.0)),
    )


def load_orders(path: str) -> List[Order]:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    return [parse_order(item) for item in data["orders"]]


def total_by_customer(orders: List[Order]) -> Dict[str, float]:
    totals: Dict[str, float] = {}
    for order in orders:
        totals[order.customer] = round(totals.get(order.customer, 0.0) + order.total, 2)
    return totals
