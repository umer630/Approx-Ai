-- Approx Doc sheets: a document's format ('markdown' or 'sheet'). Additive and idempotent; existing rows stay Markdown.
-- Row Level Security is unchanged: the documents policies from 20261204000000_approx_doc.sql cover the new column.
alter table public.documents add column if not exists format text not null default 'markdown';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'documents_format_check') then
    alter table public.documents add constraint documents_format_check check (format in ('markdown','sheet'));
  end if;
end $$;
