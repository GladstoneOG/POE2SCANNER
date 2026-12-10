from poe2_companion.catalog import ItemCatalog, find_repo_catalog_path


def test_loads_shared_catalog():
    path = find_repo_catalog_path()
    assert path is not None and path.is_file()
    catalog = ItemCatalog.load_default()
    assert len(catalog) > 1000


def test_exact_and_fuzzy_ocr_matching():
    catalog = ItemCatalog.load_default()

    # Exact names
    m1 = catalog.match_text("Divine Orb")
    assert m1 is not None
    assert m1.item.id == "Metadata/Items/Currency/CurrencyModValues"
    assert m1.score == 100.0

    m2 = catalog.match_text(["I WANT", "Chaos Orb"])
    assert m2 is not None
    assert m2.item.id == "Metadata/Items/Currency/CurrencyRerollRare"

    # Common OCR typos (0 vs O, missing apostrophe, minor typo)
    m3 = catalog.match_text("Divine 0rb")
    assert m3 is not None
    assert m3.item.id == "Metadata/Items/Currency/CurrencyModValues"

    m4 = catalog.match_text("Blacksmiths Whetstone")
    assert m4 is not None
    assert m4.item.id == "Metadata/Items/Currency/CurrencyWeaponQuality"

    m5 = catalog.match_text(["Greater Exa1ted", "Orb"])
    assert m5 is not None
    assert m5.item.id == "Metadata/Items/Currency/CurrencyAddModToRare2"

    # Pure numeric/boilerplate text should not match
    assert catalog.match_text(["I HAVE", "1,250", "56 : 1"]) is None


def test_active_league_tiebreaker():
    catalog = ItemCatalog.load_default()
    catalog.merge_server_items(
        [
            {
                "id": "Metadata/Items/Currency/CurrencyIncursionExtractAllSocketablesCurrency",
                "name": "Orb of Extraction",
                "shortName": "Orb of Extraction",
                "category": "VaalCurrency",
            }
        ],
        persist_cache=False,
    )
    m = catalog.match_text("Orb of Extraction")
    assert m is not None
    assert m.item.id == "Metadata/Items/Currency/CurrencyIncursionExtractAllSocketablesCurrency"
