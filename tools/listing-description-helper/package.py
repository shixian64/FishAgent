"""Produce a deterministic, inspectable source-only zip for the Web download."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
root = Path(__file__).resolve().parent
out = root.parents[1] / 'apps/web/public/downloads/fishagent-listing-helper.zip'
out.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(out, 'w') as z:
    for name in ('manifest.json', 'popup.html', 'popup.js', 'fill.mjs'):
        info = ZipInfo(name, (2020, 1, 1, 0, 0, 0))
        info.compress_type = ZIP_DEFLATED
        z.writestr(info, (root / name).read_bytes().replace(b'\r\n', b'\n'))
