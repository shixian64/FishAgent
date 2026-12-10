"""Internal stdin/stdout adapter. No journal, write endpoint or caller-controlled action."""
import json
import time
import sys
from pathlib import Path

# Production invokes python3 -I: resolve only the administrator-mounted helper directory.
if sys.flags.isolated:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from edit_listing import Guard, check_draft_base, listing_draft, payload, snapshot, ticket


def preview(request, fetch=snapshot):
    ids = (request["authorizeId"], request["productId"], request["itemId"])
    changes, base = listing_draft(request["draft"], ids[2])
    plan = fetch(ids, changes, request["appId"], request["secret"])
    check_draft_base(plan, base)
    payload(plan)  # decline no-op before reporting eligibility
    result = {"state": "matched", "productId": ids[1], "itemId": ids[2]}
    if request.get("issueTicket") is True:
        result["ticket"] = ticket(plan, int(time.time()))
    return result


def main():
    try:
        raw = sys.stdin.buffer.read(262145)
        if len(raw) > 262144:
            raise ValueError("oversize")
        result = preview(json.loads(raw))
    except Guard as exc:
        # Deliberately do not forward remote data, credentials, URLs or exception text.
        if str(exc) == "nothing to change":
            result = {"state": "unchanged"}
        elif "baseline" in str(exc):
            result = {"state": "conflict"}
        else:
            result = {"state": "unverified"}
    except Exception:
        result = {"state": "unavailable"}
    print(json.dumps(result))


if __name__ == "__main__":
    main()
