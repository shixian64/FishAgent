import unittest
from check_mapping import assess


class Mapping(unittest.TestCase):
    def test_scope(self):
        a = {"user_name":"shop","user_identity":"opaque","authorize_id":1,"is_valid":True,"authorize_expires":11,"valid_end_time":12}
        d = {"product_id":9223372036854775807,"product_status":22,"publish_status":3,
             "publish_shop":[{"user_name":"shop","item_id":98,"status":1}]}
        def check(shops=None, detail=None, code=0):
            return assess({"code":code,"data":{"list":[a] if shops is None else shops}},{"code":0,"data":d if detail is None else detail},"9223372036854775807","98","1",10)
        self.assertEqual(check(), "on_sale_mapping_in_snapshot")
        self.assertEqual(check([{**a,"authorize_id":2}]), "unverified_shop")
        self.assertEqual(check([a,a]), "unverified_shop")
        self.assertEqual(check([{**a,"authorize_expires":10}]), "inactive_or_unverified_entitlement")
        self.assertEqual(check(detail={**d,"product_status":21}), "not_confirmed_on_sale")
        self.assertEqual(check(detail={**d,"publish_shop":[]}), "unverified_listing")
        self.assertEqual(check(detail={**d,"product_id":98}), "unverified_product")
        self.assertEqual(check(detail={**d,"publish_shop":2*d["publish_shop"]}), "unverified_listing")
        self.assertEqual(check(code=False), "unverified_shop")
        self.assertEqual(check(detail={**d,"publish_shop":[{**d["publish_shop"][0],"status":True}]}), "unverified_listing")
