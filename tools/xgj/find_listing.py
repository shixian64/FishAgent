"""Read-only: find a candidate XianGuanJia product from an exact Goofish item ID."""
import argparse
import http.client
import os
import sys
import time

from check_mapping import assess, data, eligible_shop, positive_id
from read_mapping import read_api
from xgj_transport import DETAIL, LIST, SHOPS, _post

LIMIT = 25
DAY = 86400


def lookup(authorize, item, app, secret, days=7, ending_days_ago=0, *,
           reader=read_api, list_post=_post, wait=time.sleep, clock=time.time):
    """Inspect one complete bounded window; never return a partial or ambiguous match."""
    if not positive_id(authorize) or not positive_id(item):
        raise ValueError("invalid IDs")
    if (type(days) is not int or type(ending_days_ago) is not int or
            not 1 <= days <= 30 or not 0 <= ending_days_ago <= 180 - days):
        raise ValueError("invalid time window")
    end = int(clock()) - ending_days_ago * DAY
    shops = reader(SHOPS, {}, app, secret)
    shop, why = eligible_shop(shops, authorize, int(clock()))
    if shop is None:
        return why, None
    # List has no shop filter. Do not enumerate a multi-shop application's catalog.
    if len(data(shops)["list"]) != 1:
        return "multi_shop_requires_known_product_id", None
    wait(0.25)
    if eligible_shop(shops, authorize, int(clock()))[0] is None:
        return "inactive_or_unverified_entitlement", None
    page = data(list_post(LIST, {"product_status": 22, "update_time": [end - days * DAY, end],
                                 "page_no": 1, "page_size": LIMIT}, app, secret))
    rows, count = page.get("list"), page.get("count")
    if not isinstance(rows, list) or type(count) is not int or count < 0 or (
        type(page.get("page_no")) is not int or page["page_no"] != 1 or page.get("page_size") != LIMIT
        or type(page["page_size"]) is not int
    ):
        return "incomplete_list", None
    if count > LIMIT:
        return "narrow_update_window", None
    if len(rows) != count:
        return "incomplete_list", None
    pids = [str(row["product_id"]) for row in rows if isinstance(row, dict) and positive_id(row.get("product_id"))]
    if len(set(pids)) != count:
        return "incomplete_list", None
    match = None
    for pid in pids:
        wait(0.25)
        if eligible_shop(shops, authorize, int(clock()))[0] is None:
            return "inactive_or_unverified_entitlement", None
        envelope = reader(DETAIL, {"product_id": int(pid)}, app, secret)
        detail = data(envelope)
        links = detail.get("publish_shop")
        if (not positive_id(detail.get("product_id")) or str(detail["product_id"]) != pid
                or not isinstance(links, list) or not links
                or not all(isinstance(link, dict) and positive_id(link.get("item_id")) for link in links)):
            return "incomplete_detail", None
        if any(str(link["item_id"]) == str(item) for link in links):
            why = assess(shops, envelope, pid, item, authorize, int(clock()))
            if why != "on_sale_mapping_in_snapshot":
                return why, None
            if match is not None:
                return "ambiguous_listing", None
            match = pid
    return ("candidate_in_window", match) if match else ("not_seen_in_window", None)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--authorize-id", required=True)
    p.add_argument("--item-id", required=True)
    p.add_argument("--days", type=int, default=7)
    p.add_argument("--ending-days-ago", type=int, default=0)
    p.add_argument("--live-read-only", action="store_true")
    a = p.parse_args(argv)
    if not a.live_read_only:
        print("offline: no requests made; add --live-read-only for a bounded lookup")
        return 0
    try:
        result, pid = lookup(a.authorize_id, a.item_id, os.environ["XGJ_APP_ID"],
                             os.environ["XGJ_APP_SECRET"], a.days, a.ending_days_ago)
    except (OSError, ValueError, KeyError, RecursionError, http.client.HTTPException):
        print("lookup unavailable: verify inputs, entitlement and connection", file=sys.stderr)
        return 2
    print(result if pid is None else f"{result} product_id={pid}")
    return 0 if pid else 2


if __name__ == "__main__":
    raise SystemExit(main())
