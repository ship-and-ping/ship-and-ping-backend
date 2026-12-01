begin;
-- T92 수정1: 앱 주소는 수집 필터가 아니다. '이 웹 주소에서 온 기록만 받기'(origin_lock)를 켜고
-- 허용 출처(allowed_origins, 최대 5개·https 출처만)를 적은 앱의 공개 키만 Worker가 Origin을 검사한다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-0000-0000-000000000191'),('00000000-0000-0000-0000-000000000192');
insert into apps(id,owner_id,name,url) values
 ('00000000-0000-0000-0000-0000000001a1','00000000-0000-0000-0000-000000000191','mine','https://landing.example.com'),
 ('00000000-0000-0000-0000-0000000001a2','00000000-0000-0000-0000-000000000192','theirs',null);
insert into app_keys(app_id,kind,prefix,key_hash) values
 ('00000000-0000-0000-0000-0000000001a1','pub','sp_pub_a',repeat('a',64)),
 ('00000000-0000-0000-0000-0000000001a1','srv','sp_srv_a',repeat('b',64));

select is((select (origin_lock,allowed_origins) from apps where name='mine'),(false,'{}'::text[]),'off and empty by default');

-- 앱 주소만 있고 설정을 켜지 않으면 출처를 보지 않는다(기존 앱은 그대로 동작).
set local role service_role;
select is(lookup_key_access(repeat('a',64)),
 jsonb_build_object('app','00000000-0000-0000-0000-0000000001a1','origins',null),'app address alone is not a filter');
reset role;

-- 회원이 자기 앱에서 켠다.
select set_config('request.jwt.claims',jsonb_build_object('sub','00000000-0000-0000-0000-000000000191','role','authenticated')::text,true);
set local role authenticated;
select lives_ok($$update apps set origin_lock=true,allowed_origins='{https://example.com,https://www.example.com}'
 where id='00000000-0000-0000-0000-0000000001a1'$$,'owner turns the origin lock on');
select is_empty($$update apps set origin_lock=true,allowed_origins='{https://evil.example}'
 where id='00000000-0000-0000-0000-0000000001a2' returning id$$,'other member app untouched');
-- 형식: https 출처만, 경로·대문자·비-https·빈 값·6개 이상은 거절한다.
select throws_ok($$update apps set allowed_origins='{http://example.com}' where name='mine'$$,'23514',null,'http rejected');
select throws_ok($$update apps set allowed_origins='{capacitor://localhost}' where name='mine'$$,'23514',null,'capacitor rejected');
select throws_ok($$update apps set allowed_origins='{https://example.com/app}' where name='mine'$$,'23514',null,'path rejected');
select throws_ok($$update apps set allowed_origins='{https://Example.com}' where name='mine'$$,'23514',null,'uppercase rejected');
select throws_ok($$update apps set allowed_origins='{https://example.com:443}' where name='mine'$$,'23514',null,'default port rejected');
select throws_ok($$update apps set allowed_origins=array['https://example.com',null] where name='mine'$$,'23514',null,'null rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test,https://a.test}' where name='mine'$$,'23514',null,'duplicate rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test,https://b.test,https://c.test,https://d.test,https://e.test,https://f.test}'
 where name='mine'$$,'23514',null,'six origins rejected');
select lives_ok($$update apps set allowed_origins='{https://a.test,https://b.test:8443,https://c.test,https://xn--bj0bj06e.test,https://e.test}'
 where name='mine'$$,'five origins with port and punycode accepted');
-- T93: 포트는 1~65535만. 65536 이상이면 Worker가 그 출처를 버려 검사가 꺼질 수 있으니 저장 단계에서 막는다.
select lives_ok($$update apps set allowed_origins='{https://a.test:65535,https://b.test:1,https://c.test:9999,https://d.test:59999,https://e.test:65529}'
 where name='mine'$$,'ports up to 65535 accepted');
select throws_ok($$update apps set allowed_origins='{https://a.test:65536}' where name='mine'$$,'23514',null,'port 65536 rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test:65540}' where name='mine'$$,'23514',null,'port 65540 rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test:66000}' where name='mine'$$,'23514',null,'port 66000 rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test:99999}' where name='mine'$$,'23514',null,'port 99999 rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test:0}' where name='mine'$$,'23514',null,'port 0 rejected');
select throws_ok($$update apps set allowed_origins='{https://a.test:08443}' where name='mine'$$,'23514',null,'leading zero port rejected');
select lives_ok($$update apps set allowed_origins='{https://example.com,https://www.example.com}' where name='mine'$$,'restore list');
reset role;
select is((select (origin_lock,allowed_origins) from apps where name='theirs'),(false,'{}'::text[]),'victim app unchanged');

set local role service_role;
select is(lookup_key_access(repeat('a',64)),
 jsonb_build_object('app','00000000-0000-0000-0000-0000000001a1','origins',jsonb_build_array('https://example.com','https://www.example.com')),
 'public key gets the allowed origins');
select is(lookup_key_access(repeat('b',64)),
 jsonb_build_object('app','00000000-0000-0000-0000-0000000001a1','origins',null),'server key never gets origins');
select is(lookup_key_access(repeat('c',64)),null::jsonb,'unknown key');
reset role;

-- 켜도 목록이 비면 검사하지 않는다. 목록이 있어도 꺼 두면 검사하지 않는다.
update apps set allowed_origins='{}' where name='mine';
set local role service_role;
select is(lookup_key_access(repeat('a',64))->'origins','null'::jsonb,'empty list does not filter');
reset role;
update apps set origin_lock=false,allowed_origins='{https://example.com}' where name='mine';
set local role service_role;
select is(lookup_key_access(repeat('a',64))->'origins','null'::jsonb,'switched off does not filter');
reset role;

select * from finish();
rollback;
