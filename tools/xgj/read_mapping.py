"""Optional signed, read-only XianGuanJia mapping check. Never uses MTOP credentials."""
import argparse
import hashlib
import http.client
import json
import os
import re
import sys
import time
from contextlib import closing

from check_mapping import assess, data, positive_id

HOST = "open.goofish.pro"
SHOPS = "/api/open/user/authorize/list"
DETAIL = "/api/open/product/detail"


def sign(app_id, secret, timestamp, body):
    digest = hashlib.md5(body).hexdigest()
    return hashlib.md5(f"{app_id},{digest},{timestamp},{secret}".encode("utf-8")).hexdigest()


def read_api(path, payload, app_id, secret, connect=http.client.HTTPSConnection, clock=time.time):
    if not ((path == SHOPS and payload == {}) or
            (path == DETAIL and set(payload) == {"product_id"} and type(payload["product_id"]) is int and positive_id(payload["product_id"]))):
        raise ValueError("unsupported read operation")
    if not re.fullmatch(r"[1-9][0-9]{0,18}",app_id) or not secret:
        raise ValueError("invalid configuration")
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ts = int(clock())
    target = f"{path}?appid={app_id}&timestamp={ts}&sign={sign(app_id,secret,ts,body)}"
    # Fixed TLS origin; no redirects, retries, proxy discovery, cookie jar or request logging.
    with closing(connect(HOST, timeout=10)) as conn:
        conn.request("POST", target, body, {"Content-Type":"application/json","Accept":"application/json"})
        resp = conn.getresponse()
        if resp.status != 200:
            raise ValueError("read failed")
        raw = resp.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("oversized response")
    return json.loads(raw)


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
        rows = data(shops).get("list")
        if not isinstance(rows,list) or not any(isinstance(s,dict) and positive_id(s.get("authorize_id")) and str(s["authorize_id"])==a.authorize_id for s in rows):
            print("unverified_shop");return 2
        detail = read_api(DETAIL, {"product_id":int(a.product_id)}, key, secret)
        result = assess(shops,detail,a.product_id,a.item_id,a.authorize_id,int(time.time()))
    except (OSError, ValueError, KeyError, http.client.HTTPException, RecursionError):
        print("read_unavailable: verify local credentials, service, and response format",file=sys.stderr)
        return 2
    print(result)
    return 0 if result == "on_sale_mapping_in_snapshot" else 2


if __name__ == "__main__":
    raise SystemExit(main())
