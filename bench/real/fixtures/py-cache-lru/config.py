"""Configuration for the cache."""

from dataclasses import dataclass
from typing import Optional


@dataclass
class CacheConfig:
    ttl_seconds: Optional[float] = 300.0
    max_entries: Optional[int] = None
    name: str = "default"

    def validate(self):
        if self.ttl_seconds is not None and self.ttl_seconds < 0:
            raise ValueError("ttl_seconds must be >= 0")
        if self.max_entries is not None and self.max_entries < 1:
            raise ValueError("max_entries must be >= 1")
        return self


def from_env(env):
    ttl = env.get("CACHE_TTL")
    limit = env.get("CACHE_MAX_ENTRIES")
    return CacheConfig(
        ttl_seconds=float(ttl) if ttl else 300.0,
        max_entries=int(limit) if limit else None,
        name=env.get("CACHE_NAME", "default"),
    ).validate()


def describe(cfg):
    limit = "unbounded" if cfg.max_entries is None else str(cfg.max_entries)
    return f"{cfg.name}: ttl={cfg.ttl_seconds}s, max={limit}"
