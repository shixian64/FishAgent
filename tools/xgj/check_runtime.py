"""Linux API readiness probe. Does not read credentials, open a journal, or call a platform."""
import json
import os
from pathlib import Path
import sys

HELPERS = Path("/app/xgj")
BINDING = Path("/run/secrets/fishagent-xgj.json")
STATE = Path("/var/lib/fishagent/.fishagent-xgj")


def mount_options(lines):
    # The three exact container paths contain no spaces or mountinfo escapes.
    mounts = {}
    for line in lines:
        columns = line.split()
        if "-" not in columns or len(columns) <= columns.index("-") + 1 or len(columns) < 7:
            continue
        mounts[columns[4]] = (set(columns[5].split(",")), columns[columns.index("-")+1])
    return mounts


def inspect(mounts, helpers=HELPERS, binding=BINDING, state=STATE, access=os.access):
    failures = []
    if "ro" not in mounts.get(str(helpers), (set(), ""))[0]:
        failures.append("helpers_not_mounted_readonly")
    if "ro" not in mounts.get(str(binding), (set(), ""))[0] or not binding.is_file() or not access(binding, os.R_OK):
        failures.append("private_binding_not_readable_or_not_mounted_readonly")
    preview = not failures
    flags, fs = mounts.get(str(state), (set(), ""))
    if ("rw" not in flags or fs in ("tmpfs", "ramfs", "overlay") or not state.is_dir()
            or not access(state, os.W_OK | os.X_OK)):
        failures.append("durable_writable_journal_mount_missing")
    db = state / "operations.sqlite3"
    if db.is_symlink() or (db.exists() and (not db.is_file() or not access(db, os.R_OK | os.W_OK))):
        failures.append("journal_file_not_readable_and_writable")
    return {"preview": preview, "write": not failures, "issues": failures}


def main():
    try:
        # Import the exact adapters the API executes, including the SQLite and TLS libraries.
        sys.path.insert(0, str(HELPERS))
        import web_preview, web_apply
        if Path(web_preview.__file__).parent != HELPERS or Path(web_apply.__file__).parent != HELPERS:
            raise ImportError
        result = inspect(mount_options(Path("/proc/self/mountinfo").read_text().splitlines()))
    except Exception:
        result = {"preview": False, "write": False, "issues": ["python_helpers_or_container_mounts_unavailable"]}
    print(json.dumps(result))
    return 0 if result["write" if sys.argv[1:] == ["--require-write"] else "preview"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
