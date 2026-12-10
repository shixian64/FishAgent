import io
import json
import sqlite3
from contextlib import closing, redirect_stdout, redirect_stderr
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from edit_listing import main as edit_main, Guard, listing_draft, check_draft_base, desired_values, payload, setup, snapshot, submit, ticket, verify
from read_mapping import main as read_main
from web_apply import apply as web_apply, reconcile
from web_preview import preview as web_preview
from xgj_transport import EDIT, SHOPS


class Listing(unittest.TestCase):
    def setUp(self):
        self.ids = ("123", "9223372036854775807", "789")
        self.app = "42"
        self.shop = {"user_name": "shop1", "user_identity": "i1", "authorize_id": 123, "is_valid": True,
                     "authorize_expires": 9000, "valid_end_time": 9000}
        self.shops = [self.shop]
        self.listing = {"user_name": "shop1", "status": 1, "item_id": 789, "title": "old", "content": "old text"}
        self.product = {"product_id": int(self.ids[1]), "product_status": 22, "publish_status": 3,
                        "publish_shop": [self.listing], "price": 400, "sku_items": []}
        self.reader = Mock(side_effect=lambda route, *_: {
            "code": 0, "data": {"list": self.shops} if route == SHOPS else self.product})
        self.writer = Mock(return_value={"code": 0, "data": {"product_id": int(self.ids[1]), "product_status": 22}})
        self.changes = {"price": 399, "content": "新商品描述", "title": "old"}
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        setup(self.db)
        self.now = 1000

    def clock(self):
        return self.now

    def preview(self):
        return snapshot(self.ids, self.changes, self.app, "fixture", self.reader, self.clock)

    def apply(self, token, db=None):
        return submit(db or self.db, self.ids, self.changes, self.app, "fixture", token,
                      self.reader, self.writer, self.clock)

    def verify(self, token, confirmed):
        return verify(self.db, token, self.app, "fixture", confirmed, self.reader, self.clock)

    def test_cli_previews_a_downloaded_utf8_draft_and_refuses_drift(self):
        self.changes = {"content": "new text"}
        plan = self.preview()
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as home:
            file = Path(home) / "download.json"
            file.write_text(json.dumps({"format": "fishagent-listing-description-v1", "itemId": self.ids[2],
                                       "text": "new text", "base": "old text"}), encoding="utf-8")
            args = ["preview", "--authorize-id", self.ids[0], "--product-id", self.ids[1],
                    "--item-id", self.ids[2], "--listing-draft", str(file)]
            with patch.dict("os.environ", {"XGJ_APP_ID": "42", "XGJ_APP_SECRET": "fixture"}), patch(
                    "edit_listing.snapshot", return_value=plan), redirect_stdout(out), redirect_stderr(out):
                self.assertEqual(edit_main(args), 0)
                self.assertIn("ticket:", out.getvalue())
                plan["old"]["content"] += "!"
                self.assertEqual(edit_main(args), 2)
                self.assertIn("baseline", out.getvalue())

    def test_web_ticket_to_durable_claim_and_one_platform_write(self):
        export = {"format": "fishagent-listing-description-v1", "itemId": self.ids[2],
                  "base": self.listing["content"], "text": "new description"}
        request = dict(zip(("authorizeId", "productId", "itemId"), self.ids))
        request.update({"adminId":"admin", "accountId":"account", "appId": self.app, "secret": "fixture", "draft": export, "issueTicket": True})
        def fetch(*args):
            return snapshot(*args, self.reader, self.clock)
        def send(*args, **kw):
            return submit(*args, self.reader, self.writer, self.clock, **kw)
        with patch("web_preview.time.time", self.clock):
            request["ticket"] = web_preview(request, fetch)["ticket"]
        request["draft"] = {**export, "text": "another description"}
        with self.assertRaises(Guard):
            web_apply(request, self.db, send)
        self.writer.assert_not_called()
        request["draft"] = export
        self.assertEqual(web_apply(request, self.db, send)["state"], "accepted_pending")
        with self.assertRaises(Guard):
            web_apply(request, self.db, send)
        self.writer.assert_called_once_with(EDIT, {"product_id": int(self.ids[1]),
            "publish_shop": [{"user_name": "shop1", "content": "new description"}]}, self.app, "fixture")

    def test_reconcile_after_reopening_database_uses_durable_operation_not_latest_draft(self):
        self.changes = {"content": "new description"}
        token = ticket(self.preview(), self.now)
        args = {"appId": self.app, "secret": "fixture", "adminId": "a", "accountId": "ac",
                "authorizeId": self.ids[0], "productId": self.ids[1], "itemId": self.ids[2]}
        def check(db, token, app, secret, confirmed):
            return verify(db, token, app, secret, confirmed, self.reader, self.clock)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "operations.sqlite3"
            with closing(sqlite3.connect(path)) as db:
                setup(db)
                # Simulate a lost response. Do not repeat the platform write.
                self.writer.side_effect = TimeoutError()
                with self.assertRaises(TimeoutError):
                    submit(db,self.ids,self.changes,self.app,"fixture",token,self.reader,self.writer,self.clock,
                           web_scope=["a","ac"])
            with closing(sqlite3.connect(path)) as db:
                def state(**kw):
                    return reconcile({**args,"liveDescription":"new description",**kw}, db, check)
                self.assertEqual(state(accountId="wrong")["state"], "operator_required")
                self.assertEqual(state(itemId="999")["state"], "operator_required")
                self.assertEqual(state()["state"], "pending")  # Only Goofish matches.
                self.listing["content"] = "new description"
                self.assertEqual(state(liveDescription="later draft")["state"], "pending")
                result = state()
                self.assertEqual(result["state"], "matched")
                self.assertNotIn(token, str(result))
                with self.assertRaises(Guard):
                    state(confirmOperation="f" * 64)
                self.assertEqual(db.execute("SELECT state FROM ops").fetchone(), ("unknown",))
                self.listing["content"] = "changed between check and confirmation"
                self.assertEqual(state(confirmOperation=result["operation"])["state"], "pending")
                self.listing["content"] = "new description"
                self.assertEqual(state(confirmOperation=result["operation"])["state"], "seller_confirmed")
                self.assertEqual(db.execute("SELECT state FROM ops").fetchone(), ("seller_confirmed",))
                self.assertEqual(state()["state"], "previously_confirmed")
                self.writer.assert_called_once()

    def test_products_export_binds_item_and_exact_old_description(self):
        export = {"format": "fishagent-listing-description-v1", "itemId": self.ids[2],
                  "base": self.listing["content"], "text": "new text"}
        self.changes, base = listing_draft(export, self.ids[2])
        plan = self.preview()
        check_draft_base(plan, base)
        token = ticket(plan, self.now)
        for raw in ({**export, "price": 2}, {**export, "itemId": self.ids[1]}, {**export, "base": None}):
            with self.assertRaises(Guard):
                listing_draft(raw, self.ids[2])
        args = (self.db, self.ids, self.changes, self.app, "fixture", token, self.reader, self.writer, self.clock)
        with self.assertRaisesRegex(Guard, "baseline"):
            submit(*args, draft_base=base + " ")
        self.writer.assert_not_called()
        submit(*args, draft_base=base)
        self.writer.assert_called_once_with(EDIT, {"product_id": int(self.ids[1]),
            "publish_shop": [{"user_name": "shop1", "content": "new text"}]}, self.app, "fixture")

    def test_single_partial_post_and_separate_confirmation(self):
        plan = self.preview()
        token = ticket(plan, self.now)
        self.writer.assert_not_called()
        self.assertIn("accepted_pending", self.apply(token))
        self.writer.assert_called_once_with(EDIT, {"product_id": int(self.ids[1]), "price": 399,
            "publish_shop": [{"user_name": "shop1", "content": "新商品描述"}]}, self.app, "fixture")
        with self.assertRaises(Guard):
            self.verify(token, self.ids[2])
        self.product["price"] = 399
        self.listing["content"] = self.changes["content"]
        self.assertIn("provider_matches", self.verify(token, None))
        with self.assertRaises(Guard):
            self.verify(token, "999")
        self.assertEqual(self.verify(token, self.ids[2]), "seller_confirmed")
        with self.assertRaises(Guard):
            self.apply(token)
        self.assertEqual(self.writer.call_count, 1)

    def test_crash_or_lost_response_blocks_future_writes_after_restart(self):
        token = ticket(self.preview(), self.now)
        self.writer.side_effect = TimeoutError
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "journal"
            db = sqlite3.connect(path)
            try:
                setup(db)
                with self.assertRaises(TimeoutError):
                    self.apply(token, db)
            finally:
                db.close()
            db = sqlite3.connect(path)
            try:
                self.assertEqual(db.execute("SELECT state FROM ops").fetchone(), ("unknown",))
                with self.assertRaises(Guard):
                    self.apply(ticket(self.preview(), self.now + 1), db)
            finally:
                db.close()
        self.writer.assert_called_once()

    def test_wrong_product_receipt_is_not_accepted_or_retried(self):
        self.writer.return_value["data"]["product_id"] = int(self.ids[1]) - 1
        token = ticket(self.preview(), self.now)
        with self.assertRaisesRegex(Guard, "unmatched"):
            self.apply(token)
        with self.assertRaises(Guard):
            self.apply(token)
        self.writer.assert_called_once()
        self.assertEqual(self.db.execute("SELECT state FROM ops").fetchone(), ("unknown",))

    def test_ambiguous_response_not_accepted(self):
        self.writer.return_value = {"code": False}
        with self.assertRaises(Guard):
            self.apply(ticket(self.preview(), self.now))
        self.assertEqual(self.db.execute("SELECT state FROM ops").fetchone(), ("unknown",))

    def test_preview_cannot_be_used_after_drift_or_expiry(self):
        token = ticket(self.preview(), self.now)
        self.listing["title"] = "changed"
        with self.assertRaises(Guard):
            self.apply(token)
        token = ticket(self.preview(), self.now)
        self.shop["user_identity"] = "replacement"
        with self.assertRaises(Guard):
            self.apply(token)
        self.now += 301
        with self.assertRaises(Guard):
            self.apply(token)
        self.writer.assert_not_called()

    def test_multiple_listings_or_uncertain_skus(self):
        self.product["publish_shop"].append({**self.listing, "item_id": 700})
        with self.assertRaises(Guard):
            self.preview()
        self.product["publish_shop"].pop()
        for sku in (None, [{"price": 61}]):
            if sku is None:
                del self.product["sku_items"]
            else:
                self.product["sku_items"] = sku
            with self.assertRaises(Guard):
                self.preview()
        self.changes = {"title": "only change"}
        self.assertNotIn("sku_items", payload(self.preview()))
        self.changes = {"title": "old"}
        with self.assertRaises(Guard):
            payload(self.preview())

    def test_invalid_input(self):
        for value in ({"price": True}, {"price": 1.5}, {"price": 9999999901}, {"title": "字" * 31},
                      {"title": "a\nb"}, {"content": "<p>ok</p>"}, {"stock": 123}, {}):
            with self.subTest(value=value), self.assertRaises(Guard):
                desired_values(value)
        self.assertEqual(desired_values({"content": "一二\n三"}), {"content": "一二\n三"})

    def test_unusable_or_ambiguous_shop_stops_before_detail(self):
        for rows in ([{**self.shop, "authorize_expires": 1}], [self.shop, {**self.shop, "user_name": "other"}],
                     [self.shop, {**self.shop, "authorize_id": 99}]):
            self.shops = rows
            with self.assertRaises(Guard):
                self.preview()
            self.reader.assert_called_once()
            self.reader.reset_mock()
            with patch("read_mapping.read_api", self.reader), patch.dict("os.environ", {
                    "XGJ_APP_ID": self.app, "XGJ_APP_SECRET": "fixture"}):
                self.assertEqual(read_main(["--live-read-only", "--authorize-id", self.ids[0],
                    "--product-id", self.ids[1], "--item-id", self.ids[2]]), 2)
            self.reader.assert_called_once()
            self.reader.reset_mock()
