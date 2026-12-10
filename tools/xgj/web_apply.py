"""Separate Linux web writer. Only a saved description may change, never a price or listing ID."""
import json
from pathlib import Path
import sys
from contextlib import closing

if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from check_runtime import inspect, mount_options
from edit_listing import Guard, journal, listing_draft, submit, verify
from hashlib import sha256


def apply(request, db, send=submit):
    ids = (request["authorizeId"], request["productId"], request["itemId"])
    changes, base = listing_draft(request["draft"], ids[2])
    send(db, ids, changes, request["appId"], request["secret"], request["ticket"], draft_base=base,
         web_scope=[request["adminId"], request["accountId"]])
    return {"state": "accepted_pending", "itemId": ids[2], "productId": ids[1]}


def reconcile(request, db, check=verify):
    # One pending operation blocks new inserts; the latest row is pending or the last confirmation.
    ids = [request["authorizeId"], request["productId"], request["itemId"]]
    row = db.execute("SELECT token,plan,state FROM ops WHERE app=? AND pid=? ORDER BY rowid DESC LIMIT 1",
                     (request["appId"], ids[1])).fetchone()
    response = {"itemId": ids[2], "productId": ids[1]}
    if row is None:
        return {**response, "state": "no_pending"}
    token, raw, state = row
    plan = json.loads(raw)
    if (plan.get("web_scope") != [request["adminId"], request["accountId"]] or plan.get("ids") != ids
            or set(plan["new"]) != {"content"} or state not in ("unknown", "accepted", "seller_confirmed")):
        return {**response, "state": "operator_required"}
    if state == "seller_confirmed":
        return {**response, "state": "previously_confirmed"}
    op = sha256(token.encode()).hexdigest()
    confirmation = request.get("confirmOperation")
    if confirmation is not None and confirmation != op:
        raise Guard("different operation")
    if request["liveDescription"] != plan["new"]["content"]:
        return {**response, "state": "pending"}
    try:
        result = check(db, token, request["appId"], request["secret"], ids[2] if confirmation else None)
    except Guard:
        return {**response, "state": "pending"}
    if confirmation and result == "seller_confirmed":
        return {**response, "state": "seller_confirmed"}
    if not confirmation and result.startswith("provider_matches:"):
        return {**response, "state": "matched", "operation": op}
    raise Guard("unexpected verification result")


def main():
    try:
        directory = Path.home() / ".fishagent-xgj"
        if str(directory) != "/var/lib/fishagent/.fishagent-xgj" or not inspect(
                mount_options(Path("/proc/self/mountinfo").read_text().splitlines()))["write"]:
            raise Guard("durable journal mount required")
        raw = sys.stdin.buffer.read(262145)
        if len(raw) > 262144:
            raise Guard("oversize")
        with closing(journal()) as db:
            req = json.loads(raw)
            if sys.argv[1:] == ["--reconcile"]:
                result = reconcile(req, db)
            elif not sys.argv[1:]:
                result = apply(req, db)
            else:
                raise Guard("unknown operation")
    except Exception:
        # A lost acknowledgement and a preflight refusal must never trigger automatic retry.
        result = {"state": "not_confirmed"}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
