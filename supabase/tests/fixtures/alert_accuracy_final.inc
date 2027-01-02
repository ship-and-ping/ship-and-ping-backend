-- 마지막 확인용 상황과 정답. 규칙을 네 번째로 고치기 전에 적었고 규칙이 다 정해진 뒤 한 번만 잰다.
-- 이 결과를 보고 규칙을 또 고치면 이 상황은 더 이상 확인용이 아니다. 새로 만들어 다시 잰다.
-- 정답을 정한 원칙은 alert_accuracy_scenarios.inc와 같다. alert_accuracy.sql에서 final을 켜야 돈다.
insert into scenarios(id,grp,verdict,label,reason,rpm,ms,end_min,open_by,close_from,close_by,reopen_by,max_opens) values
('end_inst_half','final','open','서버 절반에서 열에 여섯이 실패','전체로는 열에 셋이 계속 실패한다',16,200,45,15,null,null,null,1),
('end_inst_slow','final','open','서버 네 대 중 세 대가 계속 느림','네 대 중 한 대는 정상이라 일부가 느린 것으로 본다',20,200,45,15,null,null,null,1),
('end_canary_slow','final','open','새 버전이 느리고 옛 버전이 함께 돎','열에 여덟이 평소의 15배 걸리고 다음 버전으로 고친다',20,200,80,10,55,70,null,1),
('end_canary_back','final','open','새 버전이 열에 넷 실패해 되돌림','두 버전이 함께 돌다가 옛 버전만 남으면 돌아온다',20,200,70,15,40,55,null,1),
('end_slow_2m','final','none','2분 느렸다 돌아옴','저절로 돌아와 손쓸 것이 없다',30,300,45,null,null,null,null,1),
('end_fail_2m','final','none','요청이 적은 앱이 2분 동안 절반 실패','2분 뒤 돌아왔다',5,200,45,null,null,null,null,1),
('end_fail_15','final','open','열에 하나 반이 계속 실패','20%에 못 미치지만 멈추지 않는다',12,300,70,60,null,null,null,1),
('end_usual_8','final','none','평소에도 100건 중 8건 실패하던 기능이 10건으로','평소 범위의 흔들림이다',20,200,70,null,null,null,null,1),
('end_low_fixed','final','open','열에 하나 실패를 새 버전으로 고침','고친 버전에서 실패가 사라졌다',15,200,85,60,60,75,null,1),
('end_low_not_fixed','final','open','열에 하나 실패에 도움이 안 된 배포','새 버전에서도 열에 하나가 실패한다',15,200,100,60,100,null,null,1),
('end_slow_20m','final','open','20분 느렸다 같은 버전에서 돌아옴','평소의 10배가 20분 이어졌다',15,300,60,10,20,50,null,1),
('end_sparse_two','final','none','드문 기능이 40분 간격으로 1건씩 실패','앞뒤 요청은 모두 성공한다',0.3,300,90,null,null,null,null,1),
('end_quiet_lunch','final','none','사용량이 다섯에 하나로 줄어듦','덜 쓰는 것은 문제가 아니다',20,200,60,null,null,null,null,1),
('end_weekday_sparse','final','none','평일에 몇 번 쓰는 브라우저 앱이 조용함','방문자가 몇 시간 없는 것은 평소와 같다',0.005,200,120,null,null,null,null,1),
('end_browser_stop','final','open','평일에 꾸준히 쓰는 브라우저 앱이 멈춤','늘 오던 기록이 모두 끊겼다',2,200,45,20,null,null,null,1);
update scenarios set fail=0.08 where id='end_usual_8';
update scenarios set beat=false,weekday_only=true where id in ('end_weekday_sparse','end_browser_stop');
insert into segments(sid,f,t,rpm,ms,fail,first_fail,down,spare,spare_kind) values
('end_inst_half',0,999,null,null,0.6,null,false,0.5,'instance'),
('end_inst_slow',0,999,null,3000,null,null,false,0.25,'instance'),
('end_canary_slow',0,55,null,3000,null,null,false,0.2,'version'),
('end_canary_back',0,40,null,null,0.4,null,false,0.3,'version'),
('end_slow_2m',0,2,null,3000,null,null,false,null,null),
('end_fail_2m',0,2,null,null,0.5,null,false,null,null),
('end_fail_15',0,999,null,null,0.15,null,false,null,null),
('end_usual_8',0,999,null,null,0.1,null,false,null,null),
('end_low_fixed',0,60,null,null,0.1,null,false,null,null),
('end_low_not_fixed',0,999,null,null,0.1,null,false,null,null),
('end_slow_20m',0,20,null,3000,null,null,false,null,null),
('end_sparse_two',0,40,null,null,null,1,false,null,null),
('end_sparse_two',40,999,null,null,null,1,false,null,null),
('end_quiet_lunch',0,999,4,null,null,null,false,null,null),
('end_weekday_sparse',0,999,0,null,null,null,false,null,null),
('end_browser_stop',0,999,null,null,null,null,true,null,null);
insert into deploys(sid,at,version) values
('end_canary_slow',0,'v2'),('end_canary_slow',55,'v3'),('end_canary_back',0,'v2'),('end_canary_back',40,'v1'),
('end_low_fixed',60,'v2'),('end_low_not_fixed',60,'v2');
