"""Guarded, single-operator editor for a mapped XianGuanJia listing. No delete/relist fallback."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import time
from contextlib import closing

from check_mapping import assess, data, eligible_shop, positive_id, read
from read_mapping import read_api
from xgj_transport import DETAIL, EDIT, SHOPS, _post

TTL = 300
FIELDS = {"title", "content", "price"}


class Guard(ValueError):
    """A message safe to print without response bodies, URLs or credentials."""


def desired_values(changes):
    if not isinstance(changes, dict) or not changes or changes.keys() - FIELDS:
        raise Guard("expected only title, content or price")
    for key, value in changes.items():
        if key == "price":
            if type(value) is not int or not 1 <= value <= 9999999900:
                raise Guard("price must be integer cents in range")
            continue
        if not isinstance(value, str) or not value.strip():
            raise Guard("expected nonblank text")
        lo, hi = (1, 60) if key == "title" else (5, 5000)
        width = sum(1 if ord(ch) < 128 else 2 for ch in value)
        if not lo <= width <= hi or any(
            (not ch.isprintable() and not (key == "content" and ch == "\n")) for ch in value
        ) or re.search(r"<\s*[!/?a-zA-Z]", value):
            raise Guard("unsupported text, markup or length")
    return changes


def listing_draft(raw, item_id):
    """Parse the existing /products download. A local file is not an authorization."""
    if (not isinstance(raw, dict) or set(raw) != {"format", "itemId", "base", "text"}
            or raw["format"] != "fishagent-listing-description-v1"
            or not positive_id(item_id) or raw["itemId"] != str(item_id)):
        raise Guard("invalid description draft or wrong original item ID")
    base = raw["base"]
    if not isinstance(base, str) or len(base) > 20000 or "\0" in base:
        raise Guard("invalid draft baseline")
    return desired_values({"content": raw["text"]}), base


def check_draft_base(plan, expected):
    # Deliberately exact: if the two channels render different text, require manual review.
    if expected is not None and plan["old"].get("content") != expected:
        raise Guard("provider description differs from the exported draft baseline; no edit sent")


def snapshot(ids, changes, app, secret, reader=read_api, clock=time.time):
    aid, pid, iid = ids
    if not all(positive_id(v) for v in ids):
        raise Guard("expected positive int64 identifiers")
    shops = reader(SHOPS, {}, app, secret)
    shop, why = eligible_shop(shops, aid, int(clock()))
    if shop is None:
        raise Guard(why)
    response = reader(DETAIL, {"product_id": int(pid)}, app, secret)
    why = assess(shops, response, pid, iid, aid, int(clock()))
    if why != "on_sale_mapping_in_snapshot":
        raise Guard(why)
    product = data(response)
    if len(product["publish_shop"]) != 1:
        raise Guard("shared product: editing disabled")
    listing = product["publish_shop"][0]
    if "price" in changes and product.get("sku_items") != []:
        raise Guard("SKU list not confirmed empty: price editing disabled")
    old = {}
    for field in changes:
        value = product.get(field) if field == "price" else listing.get(field)
        if type(value) is not type(changes[field]):
            raise Guard("missing or ambiguous baseline")
        old[field] = value
    return {"app": app, "ids": list(ids), "name": shop["user_name"],
            "identity": shop["user_identity"], "old": old, "new": changes}


def payload(plan):
    fields = {k: v for k, v in plan["new"].items() if plan["old"][k] != v}
    if not fields:
        raise Guard("nothing to change")
    result = {"product_id": int(plan["ids"][1])}
    if "price" in fields:
        result["price"] = fields.pop("price")
    if fields:
        result["publish_shop"] = [{"user_name": plan["name"], **fields}]
    return result


def ticket(plan, stamp):
    raw = json.dumps([stamp, plan], sort_keys=True, separators=(",", ":")).encode()
    return f"{stamp}.{hashlib.sha256(raw).hexdigest()}"


def journal():
    # Fixed per OS user; never put journals or listing data in the repository.
    directory = Path.home() / ".fishagent-xgj"
    directory.mkdir(mode=0o700, exist_ok=True)
    path = directory / "operations.sqlite3"
    os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
    db = sqlite3.connect(path)
    setup(db)
    return db


def setup(db):
    db.execute("""CREATE TABLE IF NOT EXISTS ops(
        token TEXT PRIMARY KEY, app TEXT NOT NULL, pid TEXT NOT NULL,
        plan TEXT NOT NULL, state TEXT NOT NULL)""")
    db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS active_product ON ops(app,pid)
        WHERE state != 'seller_confirmed'""")


def submit(db, ids, changes, app, secret, token, reader=read_api, writer=_post, clock=time.time, *, draft_base=None, web_scope=None):
    if not re.fullmatch(r"[0-9]{1,12}\.[0-9a-f]{64}", token):
        raise Guard("invalid preview ticket")
    stamp = int(token.split(".")[0])
    # Serialize local preflight + durable claim. Commit BEFORE the one network write.
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM ops WHERE token=? OR (app=? AND pid=? AND state!='seller_confirmed')",
                      (token, app, ids[1])).fetchone():
            raise Guard("already submitted or pending: use status/verify, do not retry")
        if not 0 <= int(clock()) - stamp <= TTL:
            raise Guard("preview expired")
        plan = snapshot(ids, desired_values(changes), app, secret, reader, clock)
        check_draft_base(plan, draft_base)
        body = payload(plan)
        if not secrets.compare_digest(ticket(plan, stamp), token) or not 0 <= int(clock()) - stamp <= TTL:
            raise Guard("preview changed or expired: preview again")
        if web_scope is not None:
            plan["web_scope"] = web_scope
        db.execute("INSERT INTO ops VALUES(?,?,?,?,?)", (token, app, ids[1], json.dumps(plan), "unknown"))
    response = writer(EDIT, body, app, secret)
    if not isinstance(response, dict) or type(response.get("code")) is not int or response["code"] != 0:
        raise Guard("provider did not confirm acceptance; inspect original listing, do not retry")
    ack = data(response)
    if (not positive_id(ack.get("product_id")) or str(ack["product_id"]) != str(ids[1])
            or type(ack.get("product_status")) is not int):
        raise Guard("unmatched edit receipt; inspect original listing, do not retry")
    with db:
        db.execute("UPDATE ops SET state='accepted' WHERE token=? AND state='unknown'", (token,))
    return "accepted_pending: not proof of a change on Goofish"


def verify(db, token, app, secret, confirmed, reader=read_api, clock=time.time):
    row = db.execute("SELECT plan,state FROM ops WHERE token=? AND app=?", (token, app)).fetchone()
    if not row:
        raise Guard("operation not found for this app")
    plan, state = json.loads(row[0]), row[1]
    if state == "seller_confirmed":
        return state
    current = snapshot(plan["ids"], plan["new"], app, secret, reader, clock)
    if (current["name"], current["identity"], current["old"]) != (plan["name"], plan["identity"], plan["new"]):
        raise Guard("provider values or seller do not match: still pending")
    if confirmed is None:
        return f"provider_matches: inspect https://www.goofish.com/item?id={plan['ids'][2]} before confirming"
    if not positive_id(confirmed) or str(confirmed) != plan["ids"][2]:
        raise Guard("confirmation requires the original Goofish item ID")
    with db:
        db.execute("UPDATE ops SET state='seller_confirmed' WHERE token=? AND app=?", (token, app))
    return "seller_confirmed"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action in ("preview", "apply"):
        p = commands.add_parser(action)
        for flag in ("authorize-id", "product-id", "item-id"):
            p.add_argument("--" + flag, required=True)
        files = p.add_mutually_exclusive_group(required=True)
        files.add_argument("--changes", help="JSON with title, content and/or price")
        files.add_argument("--listing-draft", help="original JSON file exported by the FishAgent description editor")
        if action == "apply":
            p.add_argument("--ticket", required=True)
    p = commands.add_parser("verify")
    p.add_argument("--ticket", required=True)
    p.add_argument("--seller-confirmed-item-id", help="original item ID personally verified on Goofish")
    commands.add_parser("status")
    a = parser.parse_args(argv)
    try:
        app = os.environ["XGJ_APP_ID"]
        if a.action == "status":
            with closing(journal()) as db:
                for row in db.execute("SELECT pid,state,token FROM ops WHERE app=? ORDER BY rowid DESC LIMIT 100", (app,)):
                    print(*row)
            return 0
        secret = os.environ["XGJ_APP_SECRET"]
        if a.action == "verify":
            with closing(journal()) as db:
                print(verify(db, a.ticket, app, secret, a.seller_confirmed_item_id))
        else:
            ids = (a.authorize_id, a.product_id, a.item_id)
            changes, base = (listing_draft(read(a.listing_draft), a.item_id) if a.listing_draft
                             else (desired_values(read(a.changes)), None))
            if a.action == "preview":
                plan = snapshot(ids, changes, app, secret)
                check_draft_base(plan, base)
                payload(plan)
                view = {"authorize_id": ids[0], "product_id": ids[1], "item_id": ids[2],
                        "before": plan["old"], "after": changes}
                diff = json.dumps(view, ensure_ascii=False)
                print("".join(ch if ch.isprintable() else ascii(ch)[1:-1] for ch in diff))
                print("ticket:", ticket(plan, int(time.time())))
            else:
                with closing(journal()) as db:
                    print(submit(db, ids, changes, app, secret, a.ticket, draft_base=base))
    except Guard as exc:
        print(str(exc), file=sys.stderr)
        return 2
    except (OSError, KeyError, ValueError, sqlite3.Error, RecursionError, http.client.HTTPException):
        print("operation unavailable; after apply check status/verify before any further action", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
