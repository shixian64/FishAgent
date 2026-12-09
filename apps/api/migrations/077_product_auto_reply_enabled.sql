-- Local seller preference. Remote product sync never writes this column.
ALTER TABLE products.products
  ADD COLUMN IF NOT EXISTS auto_reply_enabled boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS products_auto_reply_disabled_account_idx
  ON products.products (account_id) WHERE NOT auto_reply_enabled;
