// 화면 글자를 다듬는 도우미.
export const won = amount => Math.round(amount).toLocaleString("ko-KR") + "원";

export function shorten(text, limit = 40) {
  const clean = String(text).replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : clean.slice(0, limit - 1) + "…";
}
