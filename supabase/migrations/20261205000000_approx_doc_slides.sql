-- Approx Slides: allow 'slides' as a document format. Additive and idempotent: only the check constraint is widened;
-- no rows are changed.
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'documents_format_check'
             and pg_get_constraintdef(oid) not like '%slides%') then
    alter table public.documents drop constraint documents_format_check;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'documents_format_check') then
    alter table public.documents add constraint documents_format_check check (format in ('markdown','sheet','slides'));
  end if;
end $$;
