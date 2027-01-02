# 동네 도서관 (Next.js)

- `app/api/login/route.js`: 로그인하고 세션 쿠키를 준다
- `app/api/loans/route.js`: 내가 빌린 책. 로그인해야 본다
- `lib/session.js`: 세션 만들기와 확인. 로그인은 12시간 유지한다
