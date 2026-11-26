"""In-memory inventory with reservations."""

from utils import normalize_sku, parse_quantity


class InsufficientStock(Exception):
    """Raised when a reservation or removal asks for more than is available."""

    def __init__(self, sku, wanted, available):
        super().__init__(f"{sku}: wanted {wanted}, available {available}")
        self.sku = sku
        self.wanted = wanted
        self.available = available


class Inventory:
    LOW_STOCK_DEFAULT = 5

    def __init__(self, low_stock_threshold=LOW_STOCK_DEFAULT):
        self._on_hand = {}
        self._reserved = {}
        self.low_stock_threshold = low_stock_threshold

    def add(self, sku, quantity):
        sku = normalize_sku(sku)
        qty = parse_quantity(quantity)
        self._on_hand[sku] = self._on_hand.get(sku, 0) + qty
        return self._on_hand[sku]

    def remove(self, sku, quantity):
        sku = normalize_sku(sku)
        qty = parse_quantity(quantity)
        available = self.available(sku)
        if qty > available:
            raise InsufficientStock(sku, qty, available)
        self._on_hand[sku] -= qty
        return self._on_hand[sku]

    def reserve(self, sku, quantity):
        sku = normalize_sku(sku)
        qty = parse_quantity(quantity)
        available = self.available(sku)
        if qty > available:
            raise InsufficientStock(sku, qty, available)
        self._reserved[sku] = self._reserved.get(sku, 0) + qty
        return self._reserved[sku]

    def release(self, sku, quantity):
        sku = normalize_sku(sku)
        qty = parse_quantity(quantity)
        held = self._reserved.get(sku, 0)
        if qty > held:
            raise ValueError(f"{sku}: cannot release {qty}, only {held} reserved")
        self._reserved[sku] = held - qty
        return self._reserved[sku]

    def on_hand(self, sku):
        return self._on_hand.get(normalize_sku(sku), 0)

    def reserved(self, sku):
        return self._reserved.get(normalize_sku(sku), 0)

    def available(self, sku):
        return self.on_hand(sku) - self.reserved(sku)

    def low_stock(self):
        out = []
        for sku in sorted(self._on_hand):
            if self.available(sku) <= self.low_stock_threshold:
                out.append(sku)
        return out

    def snapshot(self):
        return {
            sku: {"on_hand": self._on_hand[sku], "reserved": self._reserved.get(sku, 0)}
            for sku in sorted(self._on_hand)
        }

    def __len__(self):
        return len(self._on_hand)
