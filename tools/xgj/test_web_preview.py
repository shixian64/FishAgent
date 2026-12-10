import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock

from edit_listing import Guard
from web_preview import preview


class WebPreview(unittest.TestCase):
    def test_real_isolated_entry_refuses_wrong_item_without_io(self):
        script = Path(__file__).with_name("web_preview.py")
        request = {"authorizeId": "1", "productId": "2", "itemId": "3", "draft": {
            "format": "fishagent-listing-description-v1", "itemId": "4", "base": "old", "text": "new description"}}
        p = subprocess.run([sys.executable, "-I", "-B", str(script)], input=json.dumps(request),
                           text=True, capture_output=True, check=True, timeout=5)
        self.assertEqual(json.loads(p.stdout), {"state": "unverified"})
        self.assertEqual(p.stderr, "")

    def test_readonly_projection_and_exact_comparison(self):
        ids = ("1", "2", "3")
        req = dict(zip(("authorizeId", "productId", "itemId"), ids))
        req.update({"appId": "4", "secret": "fixture", "draft": {"format": "fishagent-listing-description-v1",
                    "itemId": "3", "base": "old", "text": "new description"}})
        plan = {"ids": ids, "old": {"content": "old"}, "new": {"content": "new description"}, "name": "shop"}
        fetch = Mock(return_value=plan)
        self.assertEqual(preview(req, fetch), {"state": "matched", "productId": "2", "itemId": "3"})
        fetch.assert_called_once_with(ids, {"content": "new description"}, "4", "fixture")
        plan["old"]["content"] += " "
        with self.assertRaisesRegex(Guard, "baseline"):
            preview(req, fetch)
