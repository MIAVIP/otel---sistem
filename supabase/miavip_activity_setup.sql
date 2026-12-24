-- MIA VIP Otel: işlem geçmişi ve girişsiz erişim güvenliği
-- Supabase SQL Editor'da tamamını tek seferde çalıştırın.
begin;

create table if not exists public.miavip_activity_log (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  actor_email text,
  entity text not null,
  record_id text,
  job_id text,
  record_label text not null,
  action text not null,
  changes jsonb not null default '[]'::jsonb
);

alter table public.miavip_activity_log enable row level security;
revoke all on public.miavip_activity_log from public, anon, authenticated;
grant select on public.miavip_activity_log to authenticated;
create index if not exists miavip_activity_job_latest
  on public.miavip_activity_log (job_id, id desc);

-- Önceki adımda jobs için oluşturulan beş kullanıcıya ait kısıtlamayı
-- aynen kullanır. Bulunmazsa işlem tamamen iptal edilir.
do $$
declare allowed text;
begin
  select qual into allowed from pg_catalog.pg_policies
    where schemaname='public' and tablename='jobs'
      and policyname='miavip_yetkili_hesap' and permissive='RESTRICTIVE';
  if allowed is null then
    raise exception 'Mevcut miavip_yetkili_hesap politikası bulunamadı; hiçbir değişiklik uygulanmadı.';
  end if;
  drop policy if exists miavip_activity_team on public.miavip_activity_log;
  execute format('create policy miavip_activity_team on public.miavip_activity_log for select to authenticated using (%s)',allowed);
  -- Mevcut depolama izinleri korunur, invoices için ek ekip şartı konur.
  drop policy if exists miavip_invoice_team_only on storage.objects;
  execute format('create policy miavip_invoice_team_only on storage.objects as restrictive for all to authenticated using (bucket_id <> ''invoices'' or (%s)) with check (bucket_id <> ''invoices'' or (%s))',allowed,allowed);
  drop policy if exists miavip_invoice_no_anon on storage.objects;
  create policy miavip_invoice_no_anon on storage.objects as restrictive for all to anon
    using (bucket_id <> 'invoices') with check (bucket_id <> 'invoices');
end $$;

create or replace function public.miavip_capture_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_row jsonb := '{}'::jsonb;
  new_row jsonb := '{}'::jsonb;
  row_data jsonb;
  old_business jsonb;
  new_business jsonb;
  job_key text;
  label text;
  action_label text;
  actor uuid := auth.uid();
  email_address text;
  diffs jsonb := '[]'::jsonb;
  field_name text;
  field_label text;
begin
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  row_data := case when tg_op='DELETE' then old_row else new_row end;
  if tg_op='UPDATE' then
    old_business := old_row - array['updated_at','updated_by','version'];
    new_business := new_row - array['updated_at','updated_by','version'];
    if old_business = new_business then return new; end if;
  end if;
  select u.email into email_address from auth.users u where u.id=actor;
  if tg_table_name='jobs' then
    job_key:=row_data->>'id';
    label:=coalesce(nullif(row_data->>'hotel_name',''),'Otel işi');
    action_label:=case
      when tg_op='INSERT' then 'Yeni iş oluşturuldu'
      when tg_op='DELETE' then 'İş kalıcı silindi'
      when old_row->>'deleted_at' is null and new_row->>'deleted_at' is not null then 'İş çöpe taşındı'
      when old_row->>'deleted_at' is not null and new_row->>'deleted_at' is null then 'İş geri yüklendi'
      else 'İş güncellendi' end;
    if tg_op='UPDATE' and action_label='İş güncellendi' then
      for field_name,field_label in select * from (values
        ('sale','Satış tutarı'),('cost','Maliyet'),('currency','Para birimi'),
        ('exchange_rate','Kur'),('hotel_name','Otel'),('room_count','Oda sayısı'),
        ('room_type','Oda tipi'),('check_in','Giriş tarihi'),('check_out','Çıkış tarihi'),
        ('job_type','İş tipi'),('payment_method','Ödeme yöntemi'),
        ('hotel_invoice_status','Gelen fatura durumu'),
        ('customer_invoice_status','Giden fatura durumu'),('payment_status','Ödeme durumu')
      ) as fields(key,caption) loop
        if old_row->field_name is distinct from new_row->field_name then
          diffs:=diffs||jsonb_build_array(jsonb_build_object('label',field_label,
            'before',old_row->field_name,'after',new_row->field_name));
        end if;
      end loop;
      for field_name,field_label in select * from (values
        ('company_id','Firma'),('payment_card_id','Ödeme kartı'),('requester','Talep eden'),
        ('request_channel','Talep kanalı'),('notes','Notlar'),('extras','Ekstralar')
      ) as fields(key,caption) loop
        if old_row->field_name is distinct from new_row->field_name then
          diffs:=diffs||jsonb_build_array(jsonb_build_object('label',field_label));
        end if;
      end loop;
      if jsonb_array_length(diffs)=1 then action_label:=(diffs->0->>'label')||' değiştirildi'; end if;
    end if;
  elsif tg_table_name in ('job_documents','job_customers') then
    job_key:=row_data->>'job_id';
    select j.hotel_name into label from public.jobs j where j.id::text=job_key;
    label:=coalesce(label,'Otel işi');
    if tg_table_name='job_documents' then
      action_label:=case when row_data->>'kind'='outgoing' then 'Giden fatura' else 'Gelen fatura' end
        ||case when tg_op='INSERT' then ' eklendi' when tg_op='DELETE' then ' silindi'
          when old_row->>'deleted_at' is null and new_row->>'deleted_at' is not null then ' silindi'
          else ' güncellendi' end;
    else
      action_label:=case tg_op when 'INSERT' then 'Misafir bağlantısı eklendi' when 'DELETE' then 'Misafir bağlantısı kaldırıldı' else 'Misafir bağlantısı güncellendi' end;
    end if;
  else
    label:=case tg_table_name when 'companies' then 'Firma'
      when 'customers' then 'Müşteri' when 'payment_cards' then 'Ödeme kartı'
      when 'customer_companies' then 'Müşteri-firma bağlantısı' else 'Ayar' end;
    if tg_table_name in ('companies','customers') then
      label:=label||' · '||coalesce(row_data->>'name','');
    end if;
    action_label:=case tg_op when 'INSERT' then 'Kayıt eklendi' when 'DELETE' then 'Kayıt silindi'
      else case when old_row->>'deleted_at' is null and new_row->>'deleted_at' is not null then 'Kayıt arşivlendi'
      else 'Kayıt güncellendi' end end;
  end if;
  insert into public.miavip_activity_log(actor_id,actor_email,entity,record_id,job_id,record_label,action,changes)
    values (actor,email_address,tg_table_name,row_data->>'id',job_key,label,action_label,diffs);
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.miavip_capture_activity() from public,anon,authenticated;

do $$
declare t text;
begin
  foreach t in array array['jobs','job_documents','job_customers','companies','customers','customer_companies','payment_cards','app_settings'] loop
    execute format('drop trigger if exists miavip_activity_capture on public.%I',t);
    execute format('create trigger miavip_activity_capture after insert or update or delete on public.%I for each row execute function public.miavip_capture_activity()',t);
  end loop;
end $$;

create or replace function public.miavip_job_last_changes(p_job_ids text[])
returns table(job_id text, actor_email text, occurred_at timestamptz, action text)
language sql stable security invoker set search_path='' as $$
  select distinct on (a.job_id) a.job_id,a.actor_email,a.occurred_at,a.action
  from public.miavip_activity_log a
  where a.job_id=any(p_job_ids)
  order by a.job_id,a.id desc;
$$;
revoke all on function public.miavip_job_last_changes(text[]) from public,anon;
grant execute on function public.miavip_job_last_changes(text[]) to authenticated;

-- Ekranda görülen girişsiz çalıştırılabilen fonksiyonları kapatır.
-- Mevcut girişli kullanıcıların ve sunucu rolünün izinlerini korur.
do $$
declare f record; signature text;
begin
  for f in select p.oid,p.proname,pg_catalog.pg_get_function_identity_arguments(p.oid) as args
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f'
      and p.proname in ('audit_job_change','company_report','dashboard_stats','is_app_user',
        'link_customer_to_job_company','save_job','search_jobs','touch_updated_at')
  loop
    signature:=format('public.%I(%s)',f.proname,f.args);
    if pg_catalog.has_function_privilege('authenticated',f.oid,'EXECUTE') then
      execute 'grant execute on function '||signature||' to authenticated';
    end if;
    if pg_catalog.has_function_privilege('service_role',f.oid,'EXECUTE') then
      execute 'grant execute on function '||signature||' to service_role';
    end if;
    execute 'revoke execute on function '||signature||' from public, anon';
  end loop;
end $$;
commit;
notify pgrst, 'reload schema';
