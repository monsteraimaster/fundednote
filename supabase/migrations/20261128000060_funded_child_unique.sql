-- One funded account per passed challenge, even if two closers race past the existence check.
create unique index if not exists accounts_parent_account_id_key
  on public.accounts (parent_account_id) where parent_account_id is not null;
