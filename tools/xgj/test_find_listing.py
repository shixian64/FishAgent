import unittest
from unittest.mock import Mock

from find_listing import DAY, LIMIT, lookup, main
from xgj_transport import DETAIL, LIST, SHOPS


class Lookup(unittest.TestCase):
    def setUp(self):
        self.now = 1700000000
        self.shop = {"authorize_id": "1", "user_name": "same", "user_identity": "identity",
                     "is_valid": True, "authorize_expires": self.now+99, "valid_end_time": self.now+99}
        self.shops = [self.shop]
        self.pids = [2**63-2, 2**63-1]
        self.page = {"page_no": 1, "page_size": LIMIT, "count": 2,
                     "list": [{"product_id": v, "title": "identical"} for v in self.pids]}
        self.details = {v: {"product_id": v, "publish_shop": [{"user_name": "same", "status": 1, "item_id": 9+i}],
                            "product_status": 22, "publish_status": 3} for i, v in enumerate(self.pids)}
        def read(path, payload, *args):
            if path == SHOPS and payload == {}:
                return {"code": 0, "data": {"list": self.shops}}
            self.assertEqual(path, DETAIL)
            return {"code": 0, "data": self.details[payload["product_id"]]}
        self.read = Mock(side_effect=read)
        self.page_request = Mock(return_value={"code": 0, "data": self.page})

    def lookup(self, item="10", **kwargs):
        return lookup("1", item, "42", "fixture", reader=self.read, list_post=self.page_request,
                      wait=lambda _: None, clock=lambda: self.now, **kwargs)

    def test_exact_int64_no_title_guess_and_bounded_window(self):
        self.assertEqual(self.lookup(days=1, ending_days_ago=3), ("candidate_in_window", str(self.pids[1])))
        self.page_request.assert_called_once_with(LIST, {"product_status": 22, "page_size": LIMIT, "page_no": 1,
            "update_time": [self.now-4*DAY, self.now-3*DAY]}, "42", "fixture")
        self.assertEqual(self.read.call_count, 3)
        self.assertEqual(self.lookup("11"), ("not_seen_in_window", None))

    def test_no_scan_for_shared_entitlement_or_invalid_window(self):
        self.shops.append({**self.shop, "user_name": "other", "authorize_id": 9})
        self.assertEqual(self.lookup(), ("multi_shop_requires_known_product_id", None))
        self.page_request.assert_not_called()
        with self.assertRaises(ValueError):
            self.lookup(ending_days_ago=180)
        self.assertEqual(self.read.call_count, 1)

    def test_no_partial_results(self):
        for extra, reason in [
            ({"count": LIMIT+1}, "narrow_update_window"), ({"count": 3}, "incomplete_list"),
            ({"list": self.page["list"][:1]*2}, "incomplete_list"), ({"page_no": True}, "incomplete_list")
        ]:
            self.page_request.return_value = {"code": 0, "data": {**self.page, **extra}}
            self.assertEqual(self.lookup(), (reason, None))
        self.assertEqual(self.read.call_count, 4)  # only the shop checks

    def test_duplicate_mapping_and_unreadable_or_wrong_detail(self):
        self.details[self.pids[1]]["publish_shop"][0]["item_id"] = 9
        self.assertEqual(self.lookup("9"), ("ambiguous_listing", None))
        self.details[self.pids[1]]["publish_shop"][0]["user_name"] = "different"
        self.assertEqual(self.lookup("9"), ("unverified_shop", None))
        self.details[self.pids[1]]["product_id"] = self.pids[0]
        self.assertEqual(self.lookup("9"), ("incomplete_detail", None))

    def test_default_offline(self):
        self.assertEqual(main(["--authorize-id", "1", "--item-id", "10"]), 0)
