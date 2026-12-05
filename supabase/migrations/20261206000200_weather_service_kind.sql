-- T107: the Python trial called a weather API but the profile had no kind for
-- it. Same rules as 20261128005400_server_records.sql plus 'weather'.
create or replace function private.valid_profile(p jsonb) returns boolean
language plpgsql immutable strict set search_path='' as $$
declare f record; s jsonb;
begin
  if jsonb_typeof(p)<>'object' or p='{}' then return false; end if;
  for f in select * from jsonb_each(p) loop
    case
    when f.key='services' then
      if jsonb_typeof(f.value)<>'array' then return false; end if;
      if jsonb_array_length(f.value)>40 then return false; end if;
      for s in select value from jsonb_array_elements(f.value) loop
        if jsonb_typeof(s)<>'object' or not(s ?& array['feature','name','kind'])
          or s-array['feature','name','kind']<>'{}' or not private.profile_label(s->'feature',40)
          or not private.profile_label(s->'name',40) or jsonb_typeof(s->'kind')<>'string'
          or s->>'kind' not in ('map','payment','ai','mail','storage','weather','other') then return false; end if;
      end loop;
    when f.key in ('plan','database') then
      if jsonb_typeof(f.value)<>'string' or (f.key='plan' and f.value#>>'{}' not in ('free','paid','unknown'))
        or (f.key='database' and f.value#>>'{}' not in ('postgres','mysql','sqlite','mongo','none','other')) then return false; end if;
    when f.key in ('cpu_cores','memory_gb') then
      if jsonb_typeof(f.value)<>'number' then return false; end if;
      if (f.value#>>'{}')::numeric not between 0.001 and 65536 then return false; end if;
    when f.key in ('language','framework','hosting','deploy','rollback','metrics') then
      if not private.profile_label(f.value,case f.key when 'rollback' then 80 when 'metrics' then 120 else 40 end) then return false; end if;
    else return false;
    end case;
  end loop;
  return true;
end $$;
