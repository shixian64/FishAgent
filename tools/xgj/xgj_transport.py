import hashlib
import http.client
import json
import re
import time
from contextlib import closing

HOST = "open.goofish.pro"
SHOPS = "/api/open/user/authorize/list"
DETAIL = "/api/open/product/detail"
LIST = "/api/open/product/list"
EDIT = "/api/open/product/edit"


def sign(app_id, secret, timestamp, body):
    digest = hashlib.md5(body).hexdigest()
    return hashlib.md5(f"{app_id},{digest},{timestamp},{secret}".encode("utf-8")).hexdigest()


def _post(path, payload, app_id, secret, connect=http.client.HTTPSConnection, clock=time.time):
    if path not in (SHOPS, DETAIL, LIST, EDIT):
        raise ValueError("unsupported endpoint")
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
            raise ValueError("request failed")
        raw = resp.read(2_000_001)
    if len(raw) > 2_000_000:
        raise ValueError("oversized response")
    return json.loads(raw)
