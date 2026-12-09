-- One durable cursor per account. Rankings are published only on the last page.
CREATE TABLE IF NOT EXISTS products.sync_windows (
  account_id uuid PRIMARY KEY REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  token uuid NOT NULL,
  page_number integer NOT NULL,
  page_size integer NOT NULL,
  ranks jsonb NOT NULL DEFAULT '{}'::jsonb
);
