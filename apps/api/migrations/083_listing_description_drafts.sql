CREATE TABLE IF NOT EXISTS products.listing_description_drafts (
  product_id uuid NOT NULL REFERENCES products.products(id) ON DELETE CASCADE,
  item_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  base_text text NOT NULL,
  draft_text text NOT NULL,
  PRIMARY KEY (product_id, item_id)
);
