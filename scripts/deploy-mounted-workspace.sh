#!/usr/bin/env bash
# Narrow upgrade: the operator's existing namespace, bind mounts and volumes are retained.
set -Eeuo pipefail
umask 077
: "${OPS_DIR:?}" "${RELEASE_SHA:?}" "${PUBLIC_BASE_URL:?}"
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ && "$PUBLIC_BASE_URL" =~ ^https://[A-Za-z0-9.-]+$ ]]
ops=$(realpath -e "$OPS_DIR")
stage="$ops/releases/$RELEASE_SHA"; live="$ops/src"
[[ "$ops" != / && ! -L "$stage" && ! -L "$live" && "$(realpath -e "$stage")" == "$stage" && "$(realpath -e "$live")" == "$live" ]]
exec 9>"$ops/.mounted-release.lock"
flock -n 9 || { echo 'another release is running' >&2; exit 1; }
cd "$ops"
dc=(docker compose -f "$ops/compose.yaml")
cid() { "${dc[@]}" ps -q "$1"; }
mount_src() { docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$2\"}}{{.Source}}{{end}}{{end}}" "$(cid "$1")"; }
[[ "$(cat "$stage/.release-sha")" == "$RELEASE_SHA" && -s "$stage/apps/api/dist/index.js" && -s "$stage/apps/api/dist/worker.js" && -s "$stage/apps/web/dist/index.html" ]]
for svc in api worker web db redis storage; do [[ -n "$(cid "$svc")" ]]; done
[[ "$(mount_src api /workspace)" == "$live" && "$(mount_src worker /workspace)" == "$live" && "$(mount_src web /usr/share/nginx/html)" == "$live/apps/web/dist" ]]
for svc in api worker web; do [[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$(cid "$svc")")" == container:* ]]; done
cmp -s "$live/package-lock.json" "$stage/package-lock.json" || { echo 'changed dependency lock: provision dependencies separately' >&2; exit 1; }
[[ ! -e "$stage/node_modules" && ! -e "$stage/apps/web/node_modules" ]]
for m in "$live"/apps/api/migrations/*.sql; do cmp -s "$m" "$stage/apps/api/migrations/${m##*/}"; done
new=()
for m in "$stage"/apps/api/migrations/*.sql; do
  [[ -f "$live/apps/api/migrations/${m##*/}" ]] && continue
  case "${m##*/}" in
    077_product_auto_reply_enabled.sql|078_product_sync_window.sql|082_message_created_event_lookup.sql|083_listing_description_drafts.sql|084_listing_delete_state.sql|085_listing_republish.sql) new+=("$m");;
    *) echo 'unreviewed migration; refusing cutover' >&2; exit 1;;
  esac
done
for sub in node_modules apps/web/node_modules apps/api/node_modules; do
  if [[ -d "$live/$sub" ]]; then cp -a --reflink=auto "$live/$sub" "$stage/$sub"; fi
done
# Nginx reads its bind mount as a non-root user; prepare the marker before downtime.
printf '%s\n' "$RELEASE_SHA" > "$stage/apps/web/dist/release-sha.txt"
chmod 0644 "$stage/apps/web/dist/release-sha.txt"
backup=$(mktemp -d "$ops/release-backup-XXXXXXXX"); echo "backup=$backup"
swapped=0; stopped=0
restore() {
  rc=$?; trap - EXIT
  if (( rc != 0 && stopped )); then
    set +e
    if (( swapped )); then
      "${dc[@]}" stop -t 60 worker api
      if [[ -d "$backup/old-src" ]]; then
        if [[ -e "$live" ]]; then mv -T "$live" "$backup/rejected-src" || exit 1; fi
        mv -T "$backup/old-src" "$live" || exit 1
      fi
    fi
    "${dc[@]}" up -d --no-deps --no-build --pull never --force-recreate api worker web || exit 1
    echo 'previous workspace restored; database backup retained, no destructive restore performed' >&2
  fi
  exit "$rc"
}
trap restore EXIT
probe() { curl --connect-timeout 4 --max-time 10 -fsS "$1" >/dev/null; }
probe "$PUBLIC_BASE_URL/healthz"
stopped=1
"${dc[@]}" stop -t 90 worker api
[[ -z "$("${dc[@]}" ps --status running -q worker api)" ]]
"${dc[@]}" exec -T db sh -ec 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >"$backup/db.dump"
[[ -s "$backup/db.dump" ]]
"${dc[@]}" exec -T db pg_restore -l <"$backup/db.dump" >"$backup/db.toc"
grep -q 'TABLE DATA' "$backup/db.toc"
for m in "${new[@]}"; do
  echo "applying ${m##*/}"
  "${dc[@]}" exec -T db sh -ec 'PGOPTIONS="-c lock_timeout=8s -c statement_timeout=120s" exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <"$m"
done
swapped=1
mv -T "$live" "$backup/old-src"; mv -T "$stage" "$live"
"${dc[@]}" up -d --no-deps --no-build --pull never --force-recreate api worker
ready=0
for ((i=0;i<45;i++)); do
  if "${dc[@]}" exec -T api node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" && [[ -n "$(cid worker)" ]]; then ready=1; break; fi
  sleep 2
done
(( ready )) && probe "$PUBLIC_BASE_URL/readyz" || exit 1
# A healthy API does not prove its optional product editor can execute Python or
# retain the operation journal. Never advertise the new web bundle on a broken opt-in.
"${dc[@]}" exec -T api node -e '
  const read=process.env.XGJ_WEB_PREVIEW==="1", write=process.env.XGJ_WEB_WRITE==="1";
  if(!read && !write) process.exit(0);
  if(write && !read) {console.error("XGJ write requires preview");process.exit(1);}
  const {spawnSync}=require("node:child_process");
  const p=spawnSync("/usr/bin/python3",["-I","-B","/app/xgj/check_runtime.py",...(write?["--require-write"]:[])],
    {stdio:"inherit",timeout:5000,env:{LANG:"C.UTF-8",HOME:"/var/lib/fishagent"}});
  if(p.error) console.error("XGJ runtime preflight failed: check Python and helper mounts");
  process.exit(p.status===0?0:1);'
"${dc[@]}" up -d --no-deps --no-build --pull never --force-recreate web
for ((i=0;i<25;i++)); do
  if [[ "$(curl --connect-timeout 4 --max-time 10 -fsS "$PUBLIC_BASE_URL/release-sha.txt?release=$RELEASE_SHA")" == "$RELEASE_SHA" ]]; then break; fi
  sleep 2
done
[[ "$(curl --connect-timeout 4 --max-time 10 -fsS "$PUBLIC_BASE_URL/release-sha.txt?release=$RELEASE_SHA")" == "$RELEASE_SHA" ]]
probe "$PUBLIC_BASE_URL/products"; probe "$PUBLIC_BASE_URL/readyz"
for svc in api worker web; do [[ -n "$(cid "$svc")" && "$(docker inspect -f '{{.RestartCount}}' "$(cid "$svc")")" == 0 ]]; done
stopped=0; echo "release verified: $RELEASE_SHA"
