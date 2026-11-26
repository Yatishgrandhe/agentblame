"""A small in-process cache with per-entry expiry."""

import threading
import time

from config import CacheConfig

_MISSING = object()


class CacheEntry:
    __slots__ = ("value", "expires_at")

    def __init__(self, value, expires_at):
        self.value = value
        self.expires_at = expires_at

    def expired(self, now):
        return self.expires_at is not None and now >= self.expires_at


class TTLCache:
    def __init__(self, config=None, clock=None):
        self.config = config or CacheConfig()
        self._clock = clock or time.monotonic
        self._data = {}
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def _now(self):
        return self._clock()

    def _expiry(self, ttl):
        ttl = self.config.ttl_seconds if ttl is None else ttl
        if ttl is None or ttl <= 0:
            return None
        return self._now() + ttl

    def set(self, key, value, ttl=None):
        with self._lock:
            self._data[key] = CacheEntry(value, self._expiry(ttl))

    def get(self, key, default=None):
        with self._lock:
            entry = self._data.get(key, _MISSING)
            if entry is _MISSING:
                self.misses += 1
                return default
            if entry.expired(self._now()):
                del self._data[key]
                self.misses += 1
                return default
            self.hits += 1
            return entry.value

    def delete(self, key):
        with self._lock:
            return self._data.pop(key, None) is not None

    def __contains__(self, key):
        sentinel = object()
        return self.get(key, sentinel) is not sentinel

    def __len__(self):
        with self._lock:
            return len(self._data)

    def purge_expired(self):
        now = self._now()
        with self._lock:
            dead = [k for k, e in self._data.items() if e.expired(now)]
            for k in dead:
                del self._data[k]
            return len(dead)

    def stats(self):
        total = self.hits + self.misses
        ratio = self.hits / total if total else 0.0
        return {"hits": self.hits, "misses": self.misses, "hit_ratio": round(ratio, 3), "size": len(self)}

    def get_or_set(self, key, factory, ttl=None):
        value = self.get(key, _MISSING)
        if value is not _MISSING:
            return value
        value = factory()
        self.set(key, value, ttl=ttl)
        return value

    def keys(self):
        with self._lock:
            return list(self._data.keys())
