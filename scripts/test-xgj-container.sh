#!/usr/bin/env bash
# CI/local Linux Docker only. No build, merchant credentials or platform network.
set -Eeuo pipefail
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d)
volume=""
cleanup() {
  if [[ -n "$volume" ]]; then docker volume rm "$volume" >/dev/null; fi
  rm -f -- "$tmp/binding.json"
  rmdir -- "$tmp"
}
trap cleanup EXIT
printf '%s\n' '{}' > "$tmp/binding.json" # readability only; never use an operator's binding
chmod 0444 "$tmp/binding.json" # synthetic fixture readable even with all container capabilities dropped
volume=$(docker volume create)
image=node:24-bookworm
state=/var/lib/fishagent/.fishagent-xgj
base=(docker run --rm -i --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges --env HOME=/var/lib/fishagent
  --mount "type=bind,src=$repo/tools/xgj,dst=/app/xgj,readonly"
  --mount "type=bind,src=$tmp/binding.json,dst=/run/secrets/fishagent-xgj.json,readonly")
disk=(--mount "type=volume,src=$volume,dst=$state")
probe() { "${base[@]}" "$@" "$image" /usr/bin/python3 -I -B /app/xgj/check_runtime.py; }
check_json() {
  python3 -c 'import json,sys; v=json.load(sys.stdin); assert all(v.get(k)==val for k,val in json.loads(sys.argv[1]).items()), v' "$1"
}
probe | check_json '{"preview":true,"write":false}'
probe --tmpfs "$state" | check_json '{"preview":true,"write":false}'
if "${base[@]}" --tmpfs "$state" "$image" /usr/bin/python3 -I -B /app/xgj/check_runtime.py --require-write; then
  echo 'ephemeral journal incorrectly accepted' >&2; exit 1
fi
probe "${disk[@]}" | check_json '{"preview":true,"write":true}'

# Execute the deployed adapters at their actual absolute paths. An invalid draft
# fails before transport. An empty journal is not a successful reconciliation.
"${base[@]}" "$image" /usr/bin/python3 -I -B /app/xgj/web_preview.py <<<'{"authorizeId":"1","productId":"2","itemId":"3","draft":{}}' |
  check_json '{"state":"unverified"}'
query='{"authorizeId":"1","productId":"2","itemId":"3","appId":"4","adminId":"admin","accountId":"account","liveDescription":"before"}'
reconcile() {
  "${base[@]}" "${disk[@]}" "$image" /usr/bin/python3 -I -B /app/xgj/web_apply.py --reconcile <<<"$query"
}
reconcile | check_json '{"state":"no_pending","productId":"2","itemId":"3"}'
# Seed a lost receipt in the isolated journal, using the real submit path and
# explicit fake transports. Each docker run uses a fresh read-only root FS.
"${base[@]}" "${disk[@]}" "$image" /usr/bin/python3 -I -B - <<'PY'
import sys
sys.path.insert(0, "/app/xgj")
from contextlib import closing
from edit_listing import journal, snapshot, submit, ticket
from xgj_transport import SHOPS, DETAIL, EDIT
ids = ("1","2","3")
changes = {"content":"after edit"}
def reader(route, body, *_):
    if route == SHOPS and body == {}:
        data = {"list":[{"authorize_id":1,"user_name":"shop","user_identity":"owner","is_valid":True,
                         "authorize_expires":100,"valid_end_time":100}]}
    else:
        assert route == DETAIL and body == {"product_id":2}
        data = {"product_id":2,"product_status":22,"publish_status":3,
                "publish_shop":[{"item_id":3,"status":1,"user_name":"shop","content":"before"}]}
    return {"code":0,"data":data}
def writer(route, payload, *_):
    assert route == EDIT and payload == {"product_id":2,"publish_shop":[{"user_name":"shop","content":"after edit"}]}
    raise TimeoutError
plan = snapshot(ids, changes, "4", "test", reader, lambda:10)
with closing(journal()) as db:
    try:
        submit(db, ids, changes, "4", "test", ticket(plan,10), reader, writer, lambda:10,
               draft_base="before", web_scope=["admin","account"])
    except TimeoutError:
        assert db.execute("select state from ops").fetchall() == [("unknown",)]
    else:
        raise AssertionError("lost receipt not exercised")
PY
reconcile | check_json '{"state":"pending","productId":"2","itemId":"3"}'
echo 'PASS: read-only preview, ephemeral-volume refusal, durable journal across fresh offline containers'
