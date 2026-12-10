-- NULL: no operation; pending also covers an ambiguous remote outcome.
ALTER TABLE products.products ADD COLUMN IF NOT EXISTS listing_delete_state text
  CHECK (listing_delete_state IN ('pending', 'deleted'));
