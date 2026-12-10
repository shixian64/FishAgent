"""Browser test boundary. Real edit/verification logic + SQLite; no platform network calls."""
import json
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "tools/xgj"))
from edit_listing import setup, snapshot, submit, verify
from web_apply import apply, reconcile
from web_preview import preview
from xgj_transport import DETAIL, EDIT, SHOPS

mode, folder, scenario = sys.argv[1:]
root = Path(folder)
assert root.is_dir() and root.name.startswith("fish-republish-")
request = json.load(sys.stdin)
iid, pid = "11123", "9223372036854775806"
assert request["itemId"] == iid and request["productId"] == pid
assert request["appId"] == "4" and request["secret"] == "browser-fixture"
state = root / "fixture-platform.json"
current = json.loads(state.read_text(encoding="utf8"))


def reader(route, body, *_):
    if route == SHOPS and body == {}:
        expiry = int(time.time()) + 1000
        return {"code": 0, "data": {"list": [{"user_name": "shop", "user_identity": "owner", "authorize_id": 3,
                 "is_valid": True, "authorize_expires": expiry, "valid_end_time": expiry}]}}
    assert route == DETAIL and body == {"product_id": int(pid)}
    return {"code": 0, "data": {"product_id": int(pid), "product_status": 22, "publish_status": 3,
            "publish_shop": [{"user_name": "shop", "status": 1, "item_id": iid, "content": current["content"]}]}}


def writer(route, body, *_):
    assert route == EDIT and body == {"product_id": int(pid), "publish_shop": [{"user_name": "shop", "content": "新的商品说明"}]}
    current.update(content="新的商品说明", writes=current["writes"]+1)
    state.write_text(json.dumps(current), encoding="utf8")
    if scenario == "lost":
        raise TimeoutError("fixture acknowledgement lost after acceptance")
    return {"code": 0, "data": {"product_id": int(pid), "product_status": 22}}


with closing(sqlite3.connect(root / "fixture-journal.sqlite3")) as db:
    setup(db)
    if mode == "preview":
        result = preview(request, lambda *args: snapshot(*args, reader=reader))
    elif mode == "apply":
        try:
            result = apply(request, db, lambda *args, **kw: submit(*args, **kw, reader=reader, writer=writer))
        except TimeoutError:
            result = {"state": "not_confirmed"}
    else:
        assert mode == "reconcile"
        result = reconcile(request, db, lambda *args: verify(*args, reader=reader))
print(json.dumps(result))
