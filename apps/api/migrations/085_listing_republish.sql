-- One durable replacement per source. Retain the binding after success.
ALTER TABLE products.products ADD COLUMN IF NOT EXISTS republish_attempt jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS republish_confirmed_item ON products.products
  (account_id,(republish_attempt->>'itemId')) WHERE republish_attempt->>'itemId' IS NOT NULL;
