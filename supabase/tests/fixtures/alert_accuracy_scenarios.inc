-- V2-T15 시나리오와 정답. 판정 결과를 보기 전에 정답을 적었다. 결과를 보고 정답을 바꾸지 않는다.
--
-- 시각은 모두 상황이 시작되는 시각 0에서 잰 분이다. 음수는 시작 전이다.
-- 정답을 정한 원칙
--   1. 3분 안에 저절로 끝난 일은 사용자가 손쓸 것이 없으므로 문제가 아니다.
--   2. 거의 모든 요청이 실패하거나 평소의 3배 이상 느리면 10분 안에 알아야 한다.
--   3. 일부 요청만 실패하면 15분, 4xx는 사용자 쪽 이유일 수 있어 30분 안에 알면 된다.
--   4. 20%보다 낮은 비율로 계속 실패하면 60분 안에 알면 된다.
--   5. 요청이 30분에 10건이 안 되는 기능은 기록이 모일 때까지 40분을 준다.
--   6. 서버가 멈추면 15분 안에 알아야 한다.
--   7. 회복 전에는 닫히면 안 된다. 새 버전으로 고치면 15분, 같은 버전에서 느려짐이 나으면 30분,
--      실패가 나으면 60분 안에 닫혀야 한다.
--   8. 나았다 나빠지기를 되풀이하면 같은 종류의 문제는 두 번까지만 연다.
-- verdict  open 열려야 함, none 열리면 안 됨, vague 사람마다 다르게 볼 상황이라 점수에서 뺌
-- grp      tune 조정용, check 확인용. 확인용은 규칙을 고치는 동안 합계만 본다.
--          gap 리뷰에서 나온 결함의 상황. 규칙을 세 번 고친 뒤에 더했고 정답은 이 상황의 결과를 보기 전에 적었다.
create temp table scenarios(
 id text primary key, grp text not null check(grp in ('tune','check','gap','final')),
 verdict text not null check(verdict in ('open','none','vague')),
 label text not null, reason text not null,
 rpm numeric not null default 10,      -- 평소 분당 요청
 ms numeric not null default 200,      -- 평소 걸리는 시간
 fail numeric not null default 0,      -- 평소 5xx 비율
 c4 numeric not null default 0,        -- 평소 404 비율
 tail numeric not null default 0.05,   -- 평소에도 오래 걸리는 요청의 비율
 tail_x numeric not null default 3,    -- 그 요청이 걸리는 배수
 days int not null default 7,          -- 쌓인 기록 일수. 0이면 시각 0에 처음 연결한 앱
 kind text not null default 'auto' check(kind in ('auto','deep')),
 beat boolean not null default true,   -- 서버 연결 코드가 매분 자원 기록을 보내는지. false면 브라우저 전용
 day_only boolean not null default false, -- 낮에만 쓰는 앱
 weekday_only boolean not null default false, -- 주말에는 아무도 쓰지 않는 앱
 outage boolean not null default false,   -- 어제 열두 시간 동안 모두 실패했다가 고친 기능
 end_min int not null,                 -- 지켜보는 끝. 정답을 확인할 마지막 시각보다 늦다
 open_by int,                          -- 이 분까지 열려야 한다
 close_from int,                       -- 이보다 먼저 닫히면 안 된다
 close_by int,                         -- 이 분까지 모두 닫혀야 한다
 reopen_by int,                        -- 다시 나빠진 뒤 이 분에는 문제가 열려 있어야 한다
 max_opens int not null default 1      -- 같은 종류의 문제가 열려도 되는 횟수
);
-- 시각 f 이상 t 미만에 평소 값을 덮어쓴다. 비운 칸은 평소 값이다.
create temp table segments(
 sid text not null, f int not null, t int not null, rpm numeric, ms numeric, ms_to numeric,
 fail numeric, c4 numeric, c4x numeric, first_fail int, first_slow int, err text, down boolean not null default false,
 spare_fail numeric,                   -- 그 나머지 요청의 실패 비율. 비우면 평소 비율이다
 spare numeric,                        -- 이 비율의 요청은 덮어쓴 값을 쓰지 않고 평소대로 끝난다
 spare_kind text check(spare_kind in ('instance','version')) -- 정상인 다른 서버가 처리했는지, 함께 도는 옛 버전이 처리했는지
);
create temp table deploys(sid text not null, at int not null, version text not null);

insert into scenarios(id,grp,verdict,label,reason,rpm,ms,end_min,open_by,close_from,close_by,reopen_by,max_opens) values
-- 느려짐
('slow_1m','tune','none','1분만 느렸다 돌아옴','1분 뒤 저절로 돌아와 손쓸 것이 없다',20,200,45,null,null,null,null,1),
('slow_stays','tune','open','계속 느림','평소의 15배가 한 시간 이어진다',20,200,105,10,60,90,null,1),
('slow_1m_burst','tune','none','1분 느린 동안 새로고침이 몰림','요청이 5배로 몰려도 1분 뒤 끝났다',20,200,45,null,null,null,null,1),
('slow_3m','check','none','3분 느렸다 돌아옴','3분 안에 저절로 끝났다',20,200,45,null,null,null,null,1),
('slow_7m','check','vague','7분 느렸다 돌아옴','알려 주길 바라는 사람과 이미 끝난 일로 보는 사람이 갈린다',20,200,45,null,null,null,null,1),
('usual_2500','tune','none','원래 2.5초 걸리는 기능','평소와 같다',10,2500,60,null,null,null,null,1),
('newly_2500','tune','open','0.4초 기능이 2.5초로 느려짐','평소의 6배가 이어진다',10,400,40,10,null,null,null,1),
('usual_6000','check','vague','원래 6초 걸리는 기능','평소와 같지만 기능별 한도 5초를 넘어 명세는 알리게 정했다',10,6000,60,null,null,null,null,1),
('usual_mixed','tune','none','원래 셋 중 하나가 2초 넘게 걸림','느린 요청이 섞이는 비율이 평소와 같다',20,250,60,null,null,null,null,1),
('slow_gradual','tune','open','두 시간에 걸쳐 0.3초에서 3초로','27분에 평소의 3배가 되고 그 뒤 10분 안에는 알아야 한다',15,300,60,40,null,null,null,1),
('slow_gradual_long','check','open','세 시간에 걸쳐 0.5초에서 2.5초로','90분에 평소의 3배가 되고 그 뒤 10분 안에는 알아야 한다',10,500,110,100,null,null,null,1),
('slow_drift','check','none','0.3초가 0.45초로 올랐다 돌아옴','사람이 느끼기 어려운 흔들림이다',15,300,95,null,null,null,null,1),
('slow_1200','check','open','0.2초가 1.2초로','평소의 6배가 이어진다',12,200,40,10,null,null,null,1),
('slow_sparse','check','open','드물게 쓰는 기능이 계속 느림','30분에 12건쯤 쓰는 기능이 8배 느려졌다',0.4,500,60,40,null,null,null,1),
('slow_sparse_one','check','none','드물게 쓰는 기능의 느린 요청 1건','다음 요청은 평소 속도다',0.4,500,60,null,null,null,null,1),
('slow_first_call','tune','none','한 시간 쉬다 깨어난 첫 요청 2건만 느림','쉬다가 깨어난 뒤 돌아왔다',0.3,300,90,null,null,null,null,1),
('busy_ok','tune','none','사용량이 5배로 늘었지만 빠름','많이 쓰는 것은 문제가 아니다',10,200,60,null,null,null,null,1),
('overload','tune','open','사용량이 5배로 늘고 느려지고 실패함','과부하로 모두 느리다',10,200,45,10,null,null,null,1),
-- 실패
('dawn_one','tune','none','새벽에 1건 실패하고 다음은 성공','한 번 실패 뒤 계속 성공한다',0.2,200,120,null,null,null,null,1),
('day_30','tune','open','낮에 열에 셋이 계속 실패','열 명 중 셋이 계속 실패하고 새 버전으로 고친다',10,200,85,15,60,75,null,1),
('deploy_blip','tune','none','배포 순간 1분 동안 셋에 하나 오류','서버가 바뀌는 동안만 실패했다',60,200,45,null,null,null,null,1),
('deploy_bad','tune','open','배포 뒤 넷에 하나 실패','새 버전이 계속 실패하고 다음 버전으로 고친다',10,200,75,15,50,65,null,1),
('deploy_blip_low','check','none','요청이 적은 앱의 배포 순간 1분 오류','1분 뒤 돌아왔다',3,200,45,null,null,null,null,1),
('all_fail','check','open','모든 요청이 실패','40분 동안 모두 실패하고 저절로 돌아온다',5,200,105,10,40,100,null,1),
('ext_blip','tune','none','외부 서비스가 2분 끊김','2분 뒤 돌아왔다',10,200,45,null,null,null,null,1),
('ext_long','check','open','외부 서비스가 40분 지연','절반이 실패하고 나머지도 4초 걸린다',10,300,105,10,40,100,null,1),
('usual_fail_3','tune','none','평소에도 100건 중 3건 실패','평소와 같다',20,200,70,null,null,null,null,1),
('low_8','tune','open','100건 중 8건이 계속 실패','평소 0건이던 실패가 분당 두 번 넘게 이어진다',30,200,70,60,null,null,null,1),
('low_6','check','open','100건 중 6건이 계속 실패','평소 0건이던 실패가 이어진다',30,200,70,60,null,null,null,1),
('usual_fail_5','check','none','평소에도 100건 중 5건 실패','평소와 같다',20,200,70,null,null,null,null,1),
('fail_2_to_3','check','none','실패가 2%에서 3%로 흔들림','평소 범위의 흔들림이다',20,200,70,null,null,null,null,1),
('new_app_one','tune','none','처음 연결한 앱의 첫 요청 하나 실패','설정하며 한 번 틀리고 그 뒤 성공한다',1,200,60,null,null,null,null,1),
('new_app_bad','check','open','처음 연결한 앱이 절반 실패','기록이 없어도 절반이 실패하면 문제다',2,200,45,15,null,null,null,1),
('sparse_all_fail','tune','open','드물게 쓰는 기능이 계속 실패','30분에 6건뿐이지만 모두 실패한다',0.2,200,80,40,null,null,null,1),
('sparse_two_apart','check','none','드문 기능이 한 시간 간격으로 1건씩 실패','앞뒤 요청은 모두 성공한다',0.2,200,130,null,null,null,null,1),
('fail_1m_low','tune','none','요청이 적은 앱이 1분 실패','1분 뒤 돌아왔다',2,200,45,null,null,null,null,1),
('fixed_then_blip','tune','open','고친 직후 1분 오류','첫 문제만 알리면 된다. 고친 뒤 1분 오류는 저절로 끝났다',5,200,75,15,30,45,null,1),
('deploy_slow_fail','tune','open','배포 뒤 3초로 느려지고 열에 셋 실패','되돌릴 때까지 이어지고 되돌리면 돌아온다',10,200,80,15,50,65,null,1),
-- 4xx
('bot_404','tune','none','봇이 없는 주소를 두드림','한 번도 성공한 적 없는 주소다',0,50,45,null,null,null,null,1),
('deploy_404','tune','open','배포 뒤 열에 아홉이 404','배포로 주소가 사라졌고 다음 버전으로 고친다',10,100,70,15,45,60,null,1),
('usual_404','check','none','원래 열에 넷이 404인 조회','평소와 같다',10,100,60,null,null,null,null,1),
('login_401','check','none','로그인이 풀려 401이 몰림','다시 로그인하면 된다',10,100,45,null,null,null,null,1),
('bad_input_422','check','open','같은 버전에서 열에 여섯이 422','화면과 서버가 맞지 않아 계속 막힌다',10,100,50,30,null,null,null,1),
('bot_real_404','check','vague','봇이 실제 주소에 없는 번호를 20분 넣음','기록만으로 봇과 사용자를 가를 수 없다',5,100,60,null,null,null,null,1),
-- 멈춤
('stop_sparse','tune','open','하루 몇 건 쓰는 서버 앱이 멈춤','매분 오던 자원 기록이 끊겼다',0.005,200,65,15,60,63,null,1),
('quiet_sparse','tune','none','하루 몇 건 쓰는 서버 앱이 조용함','요청은 없지만 자원 기록은 온다',0.005,200,180,null,null,null,null,1),
('restart_4m','tune','none','재시작으로 4분 기록 없음','4분 뒤 돌아왔다',5,200,45,null,null,null,null,1),
('stop_busy','check','open','많이 쓰는 서버 앱이 멈춤','모든 기록이 끊겼다',20,200,45,15,null,null,null,1),
('quiet_browser','tune','none','하루 몇 번 쓰는 브라우저 앱이 조용함','방문자가 몇 시간 없는 것은 평소와 같다',0.005,200,180,null,null,null,null,1),
('stop_browser_sparse','check','vague','하루 몇 번 쓰는 브라우저 앱이 멈춤','조용한 앱과 기록이 똑같아 가를 수 없다',0.005,200,60,null,null,null,null,1),
('stop_browser_busy','check','open','많이 쓰는 브라우저 앱이 멈춤','늘 오던 기록이 모두 끊겼다',5,200,45,20,null,null,null,1),
('night_browser','check','none','낮에만 쓰는 브라우저 앱의 밤','지난 날들도 이 시각에 끝났다',5,200,70,null,null,null,null,1),
-- 되풀이
('flap_slow','tune','open','10분 느리고 10분 정상을 여섯 번','계속되는 문제지만 알림은 줄줄이 오면 안 된다',15,200,125,30,null,null,null,2),
('flap_fail','tune','open','10분 절반 실패하고 15분 정상을 여섯 번','계속되는 문제지만 알림은 줄줄이 오면 안 된다',10,200,140,35,null,null,null,2),
('flap_slow_long','tune','open','20분 느리고 35분 정상을 네 번','세 번째부터는 같은 문제의 되풀이다',15,200,215,10,null,null,null,2),
('flap_fail_short','check','open','15분 열에 넷 실패하고 20분 정상을 다섯 번','계속되는 문제지만 알림은 줄줄이 오면 안 된다',10,200,175,50,null,null,null,2),
('relapse_slow','check','open','느림이 나았다가 한 시간 뒤 다시 느림','두 번째도 놓치면 안 된다',15,200,110,10,30,60,100,2),
('relapse_fail','check','open','실패가 나았다가 90분 뒤 다시 실패','두 번째도 놓치면 안 된다',10,200,140,15,30,90,135,2),
('cron_1m','check','vague','15분마다 1분씩 느림','정해진 작업일 수도 있고 고칠 문제일 수도 있다',20,200,75,null,null,null,null,1),
-- 깊게 보기
('deep_streak','tune','open','깊게 보기가 계속 실패','사용자가 고른 핵심 기능이 모두 실패한다',0.5,800,60,15,null,null,null,1),
('deep_one_in_many','check','none','깊게 보기가 스무 건 중 1건 실패','앞뒤가 모두 성공한다',0.7,800,60,null,null,null,null,1),
('deep_one_in_few','check','vague','깊게 보기가 몇 건 중 1건 실패','핵심 기능이라 1건도 알려 달라는 사람이 있고 기존 시험은 다섯에 하나면 열게 정했다',0.2,800,60,null,null,null,null,1);

-- 리뷰 뒤에 더한 상황
insert into scenarios(id,grp,verdict,label,reason,rpm,ms,end_min,open_by,close_from,close_by,reopen_by,max_opens) values
('one_of_four','gap','open','서버 네 대 중 한 대만 계속 실패','넷에 하나가 계속 실패한다. 어느 서버가 먼저 기록을 보내는지는 사용자와 상관없다',24,200,45,15,null,null,null,1),
('one_of_four_blip','gap','none','서버 네 대 중 한 대가 1분 실패','1분 뒤 저절로 돌아왔다',24,200,45,null,null,null,null,1),
('canary_bad','gap','open','새 버전이 모두 실패하고 정상인 옛 버전이 함께 돎','새 버전을 받은 사람은 계속 실패한다. 옛 버전의 성공은 고쳐졌다는 근거가 아니다',20,200,80,10,60,75,null,1),
('canary_ok','gap','none','정상인 두 버전이 함께 돎','조금씩 배포하는 중이고 둘 다 정상이다',20,200,45,null,null,null,null,1),
('weekday_browser_stop','gap','open','평일에만 쓰는 브라우저 앱이 화요일 낮에 멈춤','평일 이 시각에는 늘 기록이 왔다. 주말이 조용한 것은 평소와 같다',5,200,45,20,null,null,null,1),
('weekday_browser_night','gap','none','평일 낮에만 쓰는 브라우저 앱의 저녁','지난 평일도 이 시각에 끝났다',5,200,70,null,null,null,null,1),
('low_6_redeploy','gap','open','100건 중 6건 실패를 고치지 않은 배포','새 버전도 똑같이 실패하므로 닫히면 안 된다',30,200,100,60,100,null,null,1),
('low_6_fixed','gap','open','100건 중 6건 실패를 고친 배포','새 버전에서 실패가 사라졌다',30,200,80,60,60,75,null,1),
('fail_drop_12','gap','open','절반 실패가 열에 하나 남짓으로 줄어 계속됨','줄었을 뿐 세 시간 내내 실패한다. 닫히거나 다시 알리면 안 된다',12,200,190,15,190,null,null,1),
('canary_part_fail','gap','open','새 버전이 열에 둘 반 실패하고 바쁜 옛 버전이 함께 돎','새 버전을 받은 사람의 실패가 이어진다. 옛 버전의 성공으로 닫히면 안 된다',60,200,80,20,60,75,null,1),
('old_tab_fail','gap','open','새 버전은 정상이고 남은 옛 버전만 실패','옛 버전을 쓰는 사람은 실패한다. 옛 버전이 사라지면 끝난 일이다',20,200,80,15,null,70,null,10),
('low_usual_fixed','gap','open','평소 100건 중 2건이던 실패가 8건이 됐다가 배포로 평소로 돌아옴','평소 비율로 돌아왔으면 고친 것이다',60,200,100,60,60,80,null,1),
('fail_drop_small','gap','open','요청이 적은 기능의 실패가 절반에서 열에 하나 반으로 줄어 계속됨','줄었을 뿐 세 시간 내내 실패한다',2,200,190,15,190,null,null,1),
('burst_then_ok','gap','none','요청이 적은 앱에 20건이 몰려 첫 8건만 실패','같은 1분 안에 나머지가 모두 성공했다',0.7,200,45,null,null,null,null,1),
('weekday_browser_stray','gap','open','평일에만 쓰는 브라우저 앱이 멈춤. 지난 주말에는 한 번씩 들렀다','주말에 한 번 들른 것은 평일에 쓰는 앱이라는 사실을 바꾸지 않는다',5,200,45,20,null,null,null,1),
('low_after_outage','gap','open','어제 긴 장애를 겪은 기능이 100건 중 6건씩 실패','장애는 평소 모습이 아니다. 평소에는 실패가 없었다',30,200,70,60,null,null,null,1);

update scenarios set tail=0.33,tail_x=9 where id='usual_mixed';
update scenarios set fail=0.03 where id='usual_fail_3';
update scenarios set fail=0.05 where id='usual_fail_5';
update scenarios set fail=0.02 where id in ('fail_2_to_3','low_usual_fixed');
update scenarios set c4=0.4 where id='usual_404';
update scenarios set c4=0.02 where id in ('bad_input_422','bot_real_404','deploy_404');
update scenarios set days=0 where id in ('new_app_one','new_app_bad');
update scenarios set kind='deep' where id like 'deep\_%';
update scenarios set beat=false where id like '%browser%';
update scenarios set day_only=true where id in ('night_browser','weekday_browser_night');
update scenarios set weekday_only=true where id like 'weekday\_%';
update scenarios set outage=true where id='low_after_outage';

insert into segments(sid,f,t,rpm,ms,ms_to,fail,c4,c4x,first_fail,first_slow,err,down) values
('slow_1m',0,1,null,3000,null,null,null,null,null,null,null,false),
('slow_stays',0,60,null,3000,null,null,null,null,null,null,null,false),
('slow_1m_burst',0,1,100,3000,null,null,null,null,null,null,null,false),
('slow_3m',0,3,null,3000,null,null,null,null,null,null,null,false),
('slow_7m',0,7,null,3000,null,null,null,null,null,null,null,false),
('newly_2500',0,999,null,2500,null,null,null,null,null,null,null,false),
('slow_gradual',0,120,null,300,3000,null,null,null,null,null,null,false),
('slow_gradual',120,999,null,3000,null,null,null,null,null,null,null,false),
('slow_gradual_long',0,180,null,500,2500,null,null,null,null,null,null,false),
('slow_gradual_long',180,999,null,2500,null,null,null,null,null,null,null,false),
('slow_drift',0,40,null,300,450,null,null,null,null,null,null,false),
('slow_drift',40,80,null,450,300,null,null,null,null,null,null,false),
('slow_1200',0,999,null,1200,null,null,null,null,null,null,null,false),
('slow_sparse',0,999,null,4000,null,null,null,null,null,null,null,false),
('slow_sparse_one',0,999,null,null,null,null,null,null,null,1,null,false),
('slow_first_call',0,999,null,null,null,null,null,null,null,2,null,false),
('busy_ok',0,40,50,null,null,null,null,null,null,null,null,false),
('overload',0,999,50,4000,null,0.1,null,null,null,null,'PoolTimeout',false),
('dawn_one',0,999,null,null,null,null,null,null,1,null,null,false),
('day_30',0,60,null,null,null,0.3,null,null,null,null,null,false),
('deploy_blip',0,1,null,null,null,0.33,null,null,null,null,'ConnectionRefused',false),
('deploy_bad',0,50,null,null,null,0.25,null,null,null,null,'KeyError',false),
('deploy_blip_low',0,1,null,null,null,1,null,null,null,null,'ConnectionRefused',false),
('all_fail',0,40,null,null,null,1,null,null,null,null,null,false),
('ext_blip',0,2,null,5000,null,0.8,null,null,null,null,'UpstreamTimeout',false),
('ext_long',0,40,null,4000,null,0.5,null,null,null,null,'UpstreamTimeout',false),
('low_8',0,999,null,null,null,0.08,null,null,null,null,null,false),
('low_6',0,999,null,null,null,0.06,null,null,null,null,null,false),
('fail_2_to_3',0,999,null,null,null,0.03,null,null,null,null,null,false),
('new_app_one',0,999,null,null,null,null,null,null,1,null,null,false),
('new_app_bad',0,999,null,null,null,0.5,null,null,null,null,null,false),
('sparse_all_fail',0,999,null,null,null,1,null,null,null,null,null,false),
('sparse_two_apart',0,60,null,null,null,null,null,null,1,null,null,false),
('sparse_two_apart',60,999,null,null,null,null,null,null,1,null,null,false),
('fail_1m_low',0,1,null,null,null,1,null,null,null,null,null,false),
('fixed_then_blip',0,30,null,null,null,0.5,null,null,null,null,null,false),
('fixed_then_blip',36,37,null,null,null,1,null,null,null,null,null,false),
('deploy_slow_fail',0,50,null,3000,null,0.3,null,null,null,null,'KeyError',false),
('bot_404',0,30,10,null,null,null,1,null,null,null,null,false),
('deploy_404',0,45,null,null,null,null,0.9,null,null,null,null,false),
('login_401',0,15,20,null,null,null,0.8,1,null,null,null,false),
('bad_input_422',0,999,null,null,null,null,0.6,null,null,null,null,false),
('bot_real_404',0,20,20,null,null,null,0.8,null,null,null,null,false),
('stop_sparse',0,60,null,null,null,null,null,null,null,null,null,true),
('quiet_sparse',0,999,0,null,null,null,null,null,null,null,null,false),
('restart_4m',0,4,null,null,null,null,null,null,null,null,null,true),
('stop_busy',0,999,null,null,null,null,null,null,null,null,null,true),
('quiet_browser',0,999,0,null,null,null,null,null,null,null,null,false),
('stop_browser_sparse',0,999,null,null,null,null,null,null,null,null,null,true),
('stop_browser_busy',0,999,null,null,null,null,null,null,null,null,null,true),
('deep_streak',0,999,null,null,null,1,null,null,null,null,null,false),
('deep_one_in_many',0,999,null,null,null,null,null,null,1,null,null,false),
('deep_one_in_few',0,999,null,null,null,null,null,null,1,null,null,false),
('relapse_slow',0,30,null,3000,null,null,null,null,null,null,null,false),
('relapse_slow',90,999,null,3000,null,null,null,null,null,null,null,false),
('relapse_fail',0,30,null,null,null,0.4,null,null,null,null,null,false),
('relapse_fail',120,999,null,null,null,0.4,null,null,null,null,null,false);
insert into segments(sid,f,t,rpm,fail,down,spare,spare_kind) values
('one_of_four',0,999,null,1,false,0.75,'instance'),
('one_of_four_blip',0,1,null,1,false,0.75,'instance'),
('canary_bad',0,60,null,1,false,0.3,'version'),
('canary_ok',0,999,null,null,false,0.3,'version'),
('weekday_browser_stop',0,999,null,null,true,null,null),
('low_6_redeploy',0,999,null,0.06,false,null,null),
('low_6_fixed',0,60,null,0.06,false,null,null),
('fail_drop_12',0,10,null,0.5,false,null,null),
('fail_drop_12',10,999,null,0.12,false,null,null),
('low_after_outage',0,999,null,0.06,false,null,null),
('weekday_browser_stray',0,999,null,null,true,null,null),
('canary_part_fail',0,60,null,0.25,false,0.5,'version'),
('old_tab_fail',0,50,null,0,false,0.5,'version'),
('low_usual_fixed',0,60,null,0.08,false,null,null),
('fail_drop_small',0,20,null,0.5,false,null,null),
('fail_drop_small',20,999,null,0.15,false,null,null);
insert into segments(sid,f,t,rpm,first_fail) values ('burst_then_ok',0,1,20,8),('slow_first_call',-60,0,0,null);
update segments set spare_fail=0.5 where sid='old_tab_fail';
insert into segments(sid,f,t,ms) select 'flap_slow',n*20,n*20+10,3000 from generate_series(0,5) n;
insert into segments(sid,f,t,fail) select 'flap_fail',n*25,n*25+10,0.5 from generate_series(0,5) n;
insert into segments(sid,f,t,ms) select 'flap_slow_long',n*55,n*55+20,3000 from generate_series(0,3) n;
insert into segments(sid,f,t,fail) select 'flap_fail_short',n*35,n*35+15,0.4 from generate_series(0,4) n;
insert into segments(sid,f,t,ms) select 'cron_1m',n*15,n*15+1,3000 from generate_series(0,7) n;

insert into deploys(sid,at,version) values
('deploy_blip',0,'v2'),('deploy_bad',0,'v2'),('deploy_bad',50,'v3'),('deploy_blip_low',0,'v2'),
('day_30',60,'v2'),('fixed_then_blip',30,'v2'),('deploy_404',0,'v2'),('deploy_404',45,'v3'),
('deploy_slow_fail',0,'v2'),('deploy_slow_fail',50,'v1'),
('canary_part_fail',0,'v2'),('canary_part_fail',60,'v3'),('old_tab_fail',0,'v2'),('low_usual_fixed',60,'v2'),
('canary_bad',0,'v2'),('canary_bad',60,'v3'),('canary_ok',0,'v2'),('low_6_redeploy',60,'v2'),('low_6_fixed',60,'v2');
