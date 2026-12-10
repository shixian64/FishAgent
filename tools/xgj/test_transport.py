import json
import unittest
from unittest.mock import Mock
from read_mapping import DETAIL, HOST, SHOPS, read_api, sign, main


class Transport(unittest.TestCase):
    def test_documented_signature(self):
        # Published protocol vector, not a configured credential.
        self.assertEqual(sign("203413189371893","o9wl81dncmvby3ijpq7eur456zhgtaxs",1636087298,b'{"product_id":"219530767978565"}'),"c26c8a48809141f3dd80bd9b9ddb41ea")

    def test_wire_exactness(self):
        conn=Mock();resp=conn.getresponse.return_value;resp.status=200;resp.read.return_value=b'{"code":0}'
        connect=Mock(return_value=conn)
        pk=9223372036854775807
        self.assertEqual(read_api(DETAIL,{"product_id":pk},"42","fixture",connect,lambda:100),{"code":0})
        connect.assert_called_once_with(HOST,timeout=10)
        method,url,body,_=conn.request.call_args.args
        self.assertEqual(method,"POST");self.assertEqual(body,b'{"product_id":9223372036854775807}')
        self.assertEqual(url,DETAIL+"?appid=42&timestamp=100&sign="+sign("42","fixture",100,body))
        conn.close.assert_called_once()
        self.assertEqual(json.loads(body)["product_id"],pk)

    def test_no_side_effects_and_no_redirect(self):
        connect=Mock()
        for path,payload in [("/api/open/product/edit",{}),(DETAIL,{"product_id":"42"}),(SHOPS,{"id":1})]:
            with self.assertRaises(ValueError):read_api(path,payload,"42","fixture",connect)
        connect.assert_not_called()
        connect.return_value.getresponse.return_value.status=307
        with self.assertRaises(ValueError):read_api(SHOPS,{},"42","fixture",connect)
        self.assertEqual(connect.call_count,1)
        self.assertEqual(main(["--authorize-id","1","--product-id","2","--item-id","3"]),0)
