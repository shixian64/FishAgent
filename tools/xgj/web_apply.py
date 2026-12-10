"""Separate Linux web writer. Only a saved description may change, never a price or listing ID."""
import json
from pathlib import Path
import sys
from contextlib import closing

if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from edit_listing import Guard, journal, listing_draft, submit


def apply(request, db, send=submit):
    ids = (request["authorizeId"], request["productId"], request["itemId"])
    changes, base = listing_draft(request["draft"], ids[2])
    send(db, ids, changes, request["appId"], request["secret"], request["ticket"], draft_base=base)
    return {"state": "accepted_pending", "itemId": ids[2], "productId": ids[1]}


def main():
    try:
        directory = Path.home() / ".fishagent-xgj"
        if str(directory) != "/var/lib/fishagent/.fishagent-xgj" or not any(
                line.split()[4] == str(directory) for line in Path("/proc/self/mountinfo").read_text().splitlines()):
            raise Guard("durable journal mount required")
        raw = sys.stdin.buffer.read(262145)
        if len(raw) > 262144:
            raise Guard("oversize")
        with closing(journal()) as db:
            result = apply(json.loads(raw), db)
    except Exception:
        # A lost acknowledgement and a preflight refusal must never trigger automatic retry.
        result = {"state": "not_confirmed"}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
