"""Offline: check a Goofish listing against two XianGuanJia read responses."""
import argparse
import json
import re
import time
from pathlib import Path


def positive_id(v):
    return type(v) in (str, int) and re.fullmatch(r"[1-9][0-9]{0,18}", str(v)) is not None and int(v) <= 2**63-1


def data(envelope):
    if not isinstance(envelope, dict) or type(envelope.get("code")) is not int or envelope["code"] != 0:
        return {}
    v = envelope.get("data")
    return v if isinstance(v, dict) else {}


def eligible_shop(response, authorize_id, now):
    rows = data(response).get("list")
    if not positive_id(authorize_id) or not isinstance(rows, list):
        return None, "unverified_shop"
    rows = [r for r in rows if isinstance(r, dict)]
    matches = [r for r in rows if positive_id(r.get("authorize_id")) and str(r["authorize_id"]) == str(authorize_id)]
    if len(matches) != 1:
        return None, "unverified_shop"
    shop = matches[0]
    name = shop.get("user_name")
    if not isinstance(name, str) or not name.strip() or sum(r.get("user_name") == name for r in rows) != 1:
        return None, "unverified_shop"
    if not isinstance(shop.get("user_identity"), str) or not shop["user_identity"].strip() or shop.get("is_valid") is not True or any(
        type(shop.get(k)) is not int or shop[k] <= now for k in ("authorize_expires", "valid_end_time")
    ):
        return None, "inactive_or_unverified_entitlement"
    return shop, None


def assess(shop_response, product_response, product_id, item_id, authorize_id, now):
    d = data(product_response)
    links = d.get("publish_shop")
    if not positive_id(product_id) or not positive_id(item_id) or not positive_id(d.get("product_id")) or str(d["product_id"]) != str(product_id):
        return "unverified_product"
    if not isinstance(links, list):
        return "unverified_listing"
    links = [s for s in links if isinstance(s, dict) and positive_id(s.get("item_id")) and str(s["item_id"]) == str(item_id)]
    if len(links) != 1 or type(links[0].get("status")) is not int or links[0]["status"] != 1:
        return "unverified_listing"
    name = links[0].get("user_name")
    shop, reason = eligible_shop(shop_response, authorize_id, now)
    if shop is None:
        return reason
    if name != shop["user_name"]:
        return "unverified_shop"
    if any(type(d.get(k)) is not int or d[k] != v for k,v in (("product_status",22),("publish_status",3))):
        return "not_confirmed_on_sale"
    return "on_sale_mapping_in_snapshot"


def read(filename):
    with Path(filename).open("rb") as f:
        raw = f.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("too large")
    return json.loads(raw)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for flag in ("shops", "detail", "product-id", "item-id", "authorize-id"):
        p.add_argument("--" + flag, required=True)
    args = p.parse_args()
    try:
        result = assess(read(args.shops), read(args.detail), args.product_id, args.item_id, args.authorize_id, int(time.time()))
    except (OSError, ValueError, RecursionError):
        result = "invalid_snapshot"
    print(result)
    raise SystemExit(0 if result == "on_sale_mapping_in_snapshot" else 2)
