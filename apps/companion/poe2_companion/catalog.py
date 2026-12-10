from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional

from rapidfuzz import fuzz, process

from .config import get_app_data_dir

# UI header/boilerplate fragments that may sneak into a loose ROI box
_BOILERPLATE_PATTERNS = [
    re.compile(r"^\s*i\s+want\s*$", re.IGNORECASE),
    re.compile(r"^\s*i\s+have\s*$", re.IGNORECASE),
    re.compile(r"^\s*want\s*$", re.IGNORECASE),
    re.compile(r"^\s*have\s*$", re.IGNORECASE),
    re.compile(r"^\s*select\s+item\s*$", re.IGNORECASE),
    re.compile(r"^\s*market\s+ratio.*$", re.IGNORECASE),
    re.compile(r"^\s*available.*$", re.IGNORECASE),
    re.compile(r"^\s*competing.*$", re.IGNORECASE),
    re.compile(r"^\s*stock.*$", re.IGNORECASE),
    re.compile(r"^\s*[\d,.\s:xX/\\+\-]+$"),
]

# Common short ticker aliases matching packages/shared/src/metadata.ts
_SHORT_ALIASES: dict[str, str] = {
    "div": "Metadata/Items/Currency/CurrencyModValues",
    "divine": "Metadata/Items/Currency/CurrencyModValues",
    "ex": "Metadata/Items/Currency/CurrencyAddModToRare",
    "exalt": "Metadata/Items/Currency/CurrencyAddModToRare",
    "exalted": "Metadata/Items/Currency/CurrencyAddModToRare",
    "g ex": "Metadata/Items/Currency/CurrencyAddModToRare2",
    "perf ex": "Metadata/Items/Currency/CurrencyAddModToRare3",
    "chaos": "Metadata/Items/Currency/CurrencyRerollRare",
    "g chaos": "Metadata/Items/Currency/CurrencyRerollRare2",
    "perf chaos": "Metadata/Items/Currency/CurrencyRerollRare3",
    "annul": "Metadata/Items/Currency/CurrencyRemoveMod",
    "regal": "Metadata/Items/Currency/CurrencyUpgradeMagicToRare",
    "vaal": "Metadata/Items/Currency/CurrencyCorrupt",
    "alch": "Metadata/Items/Currency/CurrencyUpgradeToRare",
    "mirror": "Metadata/Items/Currency/CurrencyDuplicate",
    "chance": "Metadata/Items/Currency/CurrencyUpgradeRandomly",
    "gcp": "Metadata/Items/Currency/CurrencyGemQuality",
}


@dataclass(frozen=True)
class CatalogItem:
    id: str
    name: str
    short_name: str = ""
    category: str = "Uncategorized"
    active_in_league: bool = False


@dataclass(frozen=True)
class ItemMatch:
    item: CatalogItem
    score: float  # 0..100
    matched_text: str
    candidates: tuple[tuple[str, float], ...] = ()


def normalize_item_text(raw: str) -> str:
    """Normalize OCR item text for robust fuzzy matching."""
    text = raw.strip().lower()
    # Replace curly quotes/backticks/pipes/underscores
    text = text.replace("\u2019", "'").replace("\u2018", "'").replace("`", "'")
    text = re.sub(r"[\"'.,;:!?()\[\]{}|_~•·]", " ", text)
    # Remove isolated stack count suffixes/prefixes like "x50" or leading "12 "
    text = re.sub(r"\bx\s*\d+\b", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _ocr_digit_fix(text: str) -> str:
    """Fix common Fontin OCR confusions inside words (e.g. '0rb' -> 'orb', '1ife' -> 'life')."""
    # Only replace 0 -> o when adjacent to letters (preserves gem levels like 'Level 20')
    fixed = re.sub(r"(?<=[a-z])0|0(?=[a-z])", "o", text)
    fixed = re.sub(r"(?<=[a-z])1(?=[a-z])", "l", fixed)
    fixed = re.sub(r"\brn\b", "m", fixed)
    return fixed


def _is_boilerplate(line: str) -> bool:
    stripped = line.strip()
    if len(stripped) < 2:
        return True
    return any(p.match(stripped) for p in _BOILERPLATE_PATTERNS)


def find_repo_catalog_path() -> Optional[Path]:
    """Locate packages/shared/src/itemCatalog.json relative to this package."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "packages" / "shared" / "src" / "itemCatalog.json"
        if candidate.is_file():
            return candidate
    local_copy = here.parent / "data" / "itemCatalog.json"
    if local_copy.is_file():
        return local_copy
    return None


class ItemCatalog:
    """Offline + server-synced catalog for resolving OCR'd item names to PoE 2 metadata IDs."""

    def __init__(self, items: Optional[Iterable[CatalogItem]] = None) -> None:
        self._items_by_id: dict[str, CatalogItem] = {}
        self._norm_to_ids: dict[str, list[str]] = {}
        self._search_keys: list[str] = []
        if items:
            self._set_items(items)

    @classmethod
    def load_default(cls) -> "ItemCatalog":
        catalog = cls()
        repo_path = find_repo_catalog_path()
        if repo_path:
            catalog.load_shared_json(repo_path)
        cache_path = get_app_data_dir() / "items_cache.json"
        if cache_path.is_file():
            try:
                cached = json.loads(cache_path.read_text(encoding="utf-8"))
                if isinstance(cached, list):
                    catalog.merge_server_items(cached, persist_cache=False)
            except Exception:
                pass
        return catalog

    def load_shared_json(self, json_path: Path) -> int:
        raw = json.loads(json_path.read_text(encoding="utf-8"))
        loaded: list[CatalogItem] = []
        if isinstance(raw, dict):
            for item_id, entry in raw.items():
                if not isinstance(entry, dict):
                    continue
                name = str(entry.get("n") or "").strip()
                if not name or name.startswith("[DNT]"):
                    continue
                cat = str(entry.get("c") or "Uncategorized")
                existing = self._items_by_id.get(item_id)
                loaded.append(
                    CatalogItem(
                        id=item_id,
                        name=name,
                        short_name=existing.short_name if existing else "",
                        category=cat,
                        active_in_league=existing.active_in_league if existing else False,
                    )
                )
        for item in loaded:
            self._items_by_id[item.id] = item
        self._rebuild_index()
        return len(loaded)

    def merge_server_items(self, server_items: list[dict], persist_cache: bool = True) -> int:
        """Merge items returned by GET /api/items and prioritize active-league IDs."""
        count = 0
        for entry in server_items:
            if not isinstance(entry, dict):
                continue
            item_id = str(entry.get("id") or "").strip()
            name = str(entry.get("name") or "").strip()
            if not item_id or not name:
                continue
            short_name = str(entry.get("shortName") or "").strip()
            cat = str(entry.get("category") or "Uncategorized")
            self._items_by_id[item_id] = CatalogItem(
                id=item_id,
                name=name,
                short_name=short_name,
                category=cat,
                active_in_league=True,
            )
            count += 1
        self._rebuild_index()
        if persist_cache and count > 0:
            try:
                cache_path = get_app_data_dir() / "items_cache.json"
                cache_path.write_text(json.dumps(server_items), encoding="utf-8")
            except Exception:
                pass
        return count

    def _set_items(self, items: Iterable[CatalogItem]) -> None:
        self._items_by_id = {it.id: it for it in items}
        self._rebuild_index()

    def _rebuild_index(self) -> None:
        norm_map: dict[str, list[str]] = {}
        for item in self._items_by_id.values():
            key = normalize_item_text(item.name)
            if not key:
                continue
            norm_map.setdefault(key, []).append(item.id)
        # Sort duplicate-name IDs so active-league items win first
        for key, ids in norm_map.items():
            ids.sort(key=lambda i: (not self._items_by_id[i].active_in_league, len(i), i))
        self._norm_to_ids = norm_map
        self._search_keys = list(norm_map.keys())

    def __len__(self) -> int:
        return len(self._items_by_id)

    def get(self, item_id: str) -> Optional[CatalogItem]:
        return self._items_by_id.get(item_id)

    def all_items(self) -> list[CatalogItem]:
        return sorted(self._items_by_id.values(), key=lambda x: (not x.active_in_league, x.name.lower()))

    def match_text(
        self,
        raw_text: str | Iterable[str],
        min_score: float = 72.0,
    ) -> Optional[ItemMatch]:
        """Resolve OCR text (single string or list of detected lines) to the best CatalogItem."""
        if not self._search_keys:
            return None

        if isinstance(raw_text, str):
            raw_lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
        else:
            raw_lines = [str(ln).strip() for ln in raw_text if str(ln).strip()]

        filtered_lines = [ln for ln in raw_lines if not _is_boilerplate(ln)]
        if not filtered_lines:
            return None

        # Candidate queries: combined multi-line text (for wrapped long names like Omens / Soul Cores)
        # AND each individual line (in case ROI caught extra UI text on another line).
        queries: list[str] = []
        combined = " ".join(filtered_lines)
        queries.append(combined)
        if len(filtered_lines) > 1:
            queries.extend(filtered_lines)
            # Also try adjacent line pairs
            for idx in range(len(filtered_lines) - 1):
                queries.append(f"{filtered_lines[idx]} {filtered_lines[idx + 1]}")

        best_match: Optional[ItemMatch] = None

        for query in queries:
            norm = normalize_item_text(query)
            if not norm:
                continue
            variants = [norm]
            fixed = _ocr_digit_fix(norm)
            if fixed != norm:
                variants.append(fixed)

            for variant in variants:
                # 1. Exact alias hit
                alias_id = _SHORT_ALIASES.get(variant)
                if alias_id and alias_id in self._items_by_id:
                    return ItemMatch(
                        item=self._items_by_id[alias_id],
                        score=100.0,
                        matched_text=query,
                        candidates=((self._items_by_id[alias_id].name, 100.0),),
                    )

                # 2. Exact normalized catalog hit
                if variant in self._norm_to_ids:
                    item = self._items_by_id[self._norm_to_ids[variant][0]]
                    return ItemMatch(
                        item=item,
                        score=100.0,
                        matched_text=query,
                        candidates=((item.name, 100.0),),
                    )

                # 3. Fuzzy search with rapidfuzz
                # Combine ratio + token_sort_ratio so word order or small OCR typos score accurately
                # without letting short substrings falsely score 100% against long names.
                results = process.extract(
                    variant,
                    self._search_keys,
                    scorer=fuzz.ratio,
                    limit=5,
                )
                w_results = process.extract(
                    variant,
                    self._search_keys,
                    scorer=fuzz.WRatio,
                    limit=3,
                )

                scored: dict[str, float] = {}
                for key, sc, _ in results:
                    scored[key] = max(scored.get(key, 0.0), float(sc))
                for key, sc, _ in w_results:
                    # Slight penalty on WRatio partial matches so exact-length matches win
                    length_ratio = min(len(variant), len(key)) / max(1, max(len(variant), len(key)))
                    adjusted = float(sc) * (0.85 + 0.15 * length_ratio)
                    scored[key] = max(scored.get(key, 0.0), adjusted)

                ranked = sorted(
                    scored.items(),
                    key=lambda kv: (
                        kv[1] + (1.5 if self._items_by_id[self._norm_to_ids[kv[0]][0]].active_in_league else 0.0),
                        -abs(len(kv[0]) - len(variant)),
                    ),
                    reverse=True,
                )
                if not ranked:
                    continue

                top_key, top_score = ranked[0]
                top_item = self._items_by_id[self._norm_to_ids[top_key][0]]
                top_candidates = tuple(
                    (self._items_by_id[self._norm_to_ids[k][0]].name, round(s, 1))
                    for k, s in ranked[:5]
                )
                cand = ItemMatch(
                    item=top_item,
                    score=round(min(99.9, top_score), 1),
                    matched_text=query,
                    candidates=top_candidates,
                )
                if best_match is None or cand.score > best_match.score:
                    best_match = cand

        if best_match and best_match.score >= min_score:
            return best_match
        return None
