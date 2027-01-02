# 공구 빌려 쓰기 (Next.js)

- `app/api/items/route.js`: 공구 목록
- `app/api/items/[id]/route.js`: 공구 하나
- `lib/catalog.js`: 공구 기록
- `lib/items-client.js`: 브라우저에서 목록과 상세를 부른다
- `components/ItemCard.jsx`: 목록의 카드. 누르면 상세를 부른다
