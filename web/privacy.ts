// 개인정보처리방침(public/privacy.html) 배포 전 검사. Pages 빌드(vite.config.ts)와 web/privacy.test.ts가 함께 쓴다.
// 운영자 문의처 같은 빈칸은 `<span data-fill="...">[설명]</span>`처럼 대괄호 자리표시자로 둔다.
// 하나라도 남아 있으면 플레이 등록·배포용 문서로 내보내지 않도록 Pages 빌드를 실패시킨다.
export function privacyPlaceholders(html: string): string[] {
  const found = [...html.matchAll(/\[[^\]<>\n]{1,40}\]/g)].map((match) => match[0]);
  if (/\sdata-fill=/.test(html)) found.push("data-fill");
  return found;
}

export function checkPrivacy(html: string): void {
  const left = privacyPlaceholders(html);
  if (left.length > 0) {
    throw new Error(`privacy.html still has placeholders (${left.join(", ")}): fill them before deploying`);
  }
}
