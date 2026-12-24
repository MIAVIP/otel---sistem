-- Otel işlem geçmişi: gerçek misafir değişiklikleri ve eski teknik satırların ayrılması.
-- Mevcut işlere, faturalara ve audit kayıtlarına dokunmaz.
begin;

create table if not exists public.miavip_guest_change_pending (
  tx_id bigint not null,
  job_id text not null,
  customer_id text not null,
  existed_before boolean not null,
  actor_id uuid,
  actor_email text,
  primary key(tx_id,job_id,customer_id)
);
alter table public.miavip_guest_change_pending enable row level security;
revoke all on public.miavip_guest_change_pending from public,anon,authenticated;

-- Bir işlemde aynı misafir silinip yeniden eklenirse ilk durumunu koru.
create or replace function public.miavip_note_guest_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  tx bigint := pg_catalog.txid_current();
  actor uuid := auth.uid();
  email_address text;
begin
  if tg_op='UPDATE' then
    if old.job_id is not distinct from new.job_id
       and old.customer_id is not distinct from new.customer_id then
      return null;
    end if;
  end if;
  select u.email into email_address from auth.users u where u.id=actor;
  if tg_op in ('DELETE','UPDATE') then
    insert into public.miavip_guest_change_pending(tx_id,job_id,customer_id,existed_before,actor_id,actor_email)
      values(tx,old.job_id::text,old.customer_id::text,true,actor,email_address)
      on conflict(tx_id,job_id,customer_id) do nothing;
  end if;
  if tg_op in ('INSERT','UPDATE') then
    insert into public.miavip_guest_change_pending(tx_id,job_id,customer_id,existed_before,actor_id,actor_email)
      values(tx,new.job_id::text,new.customer_id::text,false,actor,email_address)
      on conflict(tx_id,job_id,customer_id) do nothing;
  end if;
  return null;
end $$;

-- İşlemin sonunda ilk ve son üyelik durumlarını karşılaştır.
create or replace function public.miavip_finish_guest_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  pending record;
  job_key public.job_customers.job_id%type;
  customer_key public.job_customers.customer_id%type;
  exists_after boolean;
  hotel_label text;
begin
  for pending in
    delete from public.miavip_guest_change_pending
    where tx_id=pg_catalog.txid_current()
    returning *
  loop
    job_key:=pending.job_id;
    customer_key:=pending.customer_id;
    select exists(
      select 1 from public.job_customers jc
      where jc.job_id=job_key and jc.customer_id=customer_key
    ) into exists_after;
    if pending.existed_before=exists_after then continue; end if;
    -- İş tamamen silinmişse ayrı misafir satırı oluşturma.
    select j.hotel_name into hotel_label from public.jobs j where j.id=job_key;
    if not found then continue; end if;
    insert into public.miavip_activity_log
      (actor_id,actor_email,entity,record_id,job_id,record_label,action,changes)
    values
      (pending.actor_id,pending.actor_email,'job_customers',pending.customer_id,
       pending.job_id,coalesce(hotel_label,'Otel işi'),
       case when exists_after then 'Misafir eklendi' else 'Misafir kaldırıldı' end,
       '[]'::jsonb);
  end loop;
  return null;
end $$;

revoke all on function public.miavip_note_guest_change() from public,anon,authenticated;
revoke all on function public.miavip_finish_guest_change() from public,anon,authenticated;

-- Yalnız eski teknik audit tetikleyicisini değiştir; diğer tablolar aynen kalır.
drop trigger if exists miavip_activity_capture on public.job_customers;
drop trigger if exists miavip_guest_note on public.job_customers;
drop trigger if exists miavip_guest_finish on public.job_customers;
create trigger miavip_guest_note
  after insert or update or delete on public.job_customers
  for each row execute function public.miavip_note_guest_change();
create constraint trigger miavip_guest_finish
  after insert or update or delete on public.job_customers
  deferrable initially deferred
  for each row execute function public.miavip_finish_guest_change();

-- Eski sürümün ürettiği, gerçek değişiklik olduğu doğrulanamayan teknik satırları
-- son değişiklik hesabından çıkar. Ham audit kayıtlarını silme.
create or replace function public.miavip_job_last_changes(p_job_ids text[])
returns table(job_id text,actor_email text,occurred_at timestamptz,action text)
language sql stable security invoker set search_path='' as $$
  select distinct on (a.job_id) a.job_id,a.actor_email,a.occurred_at,a.action
  from public.miavip_activity_log a
  where a.job_id=any(p_job_ids)
    and a.action not in ('Misafir bağlantısı eklendi','Misafir bağlantısı kaldırıldı','Misafir bağlantısı güncellendi')
  order by a.job_id,a.id desc;
$$;
revoke all on function public.miavip_job_last_changes(text[]) from public,anon;
grant execute on function public.miavip_job_last_changes(text[]) to authenticated;

commit;
notify pgrst,'reload schema';
