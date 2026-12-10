"""Optional signed, read-only XianGuanJia mapping check. Never uses MTOP credentials."""
import argparse
import http.client
import os
import sys
import time

from check_mapping import assess, eligible_shop, positive_id
from xgj_transport import DETAIL, HOST, SHOPS, _post, sign


def read_api(path, payload, app_id, secret, connect=http.client.HTTPSConnection, clock=time.time):
    if not ((path == SHOPS and payload == {}) or
            (path == DETAIL and set(payload) == {"product_id"} and type(payload["product_id"]) is int and positive_id(payload["product_id"]))):
        raise ValueError("unsupported read operation")
    return _post(path, payload, app_id, secret, connect, clock)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--live-read-only", action="store_true", help="explicitly allow exactly two provider read requests")
    for key in ("authorize-id","product-id","item-id"):
        p.add_argument("--"+key, required=True)
    a = p.parse_args(argv)
    if not all(positive_id(x) for x in (a.authorize_id,a.product_id,a.item_id)):
        p.error("expected positive int64 identifiers")
    if not a.live_read_only:
        print("offline: no requests made; use check_mapping.py with local snapshots")
        return 0
    try:
        key,secret = os.environ["XGJ_APP_ID"],os.environ["XGJ_APP_SECRET"]
        shops = read_api(SHOPS, {}, key, secret)
        shop, reason = eligible_shop(shops, a.authorize_id, int(time.time()))
        if shop is None:
            print(reason)
            return 2
        detail = read_api(DETAIL, {"product_id":int(a.product_id)}, key, secret)
        result = assess(shops,detail,a.product_id,a.item_id,a.authorize_id,int(time.time()))
    except (OSError, ValueError, KeyError, http.client.HTTPException, RecursionError):
        print("read_unavailable: verify local credentials, service, and response format",file=sys.stderr)
        return 2
    print(result)
    return 0 if result == "on_sale_mapping_in_snapshot" else 2


if __name__ == "__main__":
    raise SystemExit(main())
