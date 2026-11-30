// 이름 뒤 조사를 받침에 맞춘다. 기능·앱 이름은 사용자가 정하므로 문구에 조사를 고정해 두면
// "장소 목록 보기이"처럼 틀린다. 읽는 소리를 정할 수 없으면 "이(가)"처럼 둘 다 적는다.

export type JosaPair = "이/가" | "을/를" | "은/는" | "과/와" | "으로/로";

type Final = "none" | "rieul" | "other" | "unknown";

const both: Record<JosaPair, string> = {
  "이/가": "이(가)", "을/를": "을(를)", "은/는": "은(는)", "과/와": "과(와)", "으로/로": "(으)로",
};

// 영문 글자를 하나씩 읽을 때 끝소리: L(엘)·R(알)은 ㄹ, M(엠)·N(엔)은 받침, 나머지는 받침 없음.
const letterFinal = (c: string): Final =>
  c === "L" || c === "R" ? "rieul" : c === "M" || c === "N" ? "other" : "none";

// 숫자를 한국어로 읽을 때 끝소리. 끝자리가 0이면 십·백·천·만 같은 자리 이름이 끝소리가 된다.
const digitFinal: Final[] = ["other", "rieul", "none", "other", "none", "none", "other", "rieul", "rieul", "none"];
function numberFinal(digits: string): Final {
  const n = digits.replace(/^0+(?=\d)/, "");
  if (n === "0") return "other"; // 영
  // 십·백·천·만은 모두 ㄹ이 아닌 받침이다.
  return n.endsWith("0") ? "other" : digitFinal[Number(n.at(-1))];
}

function finalSound(word: string): Final {
  const match = /([가-힣]|[A-Za-z]+|\d+)[^가-힣A-Za-z\d]*$/.exec(word);
  if (!match) return "unknown";
  const token = match[1];
  const code = token.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    const jong = (code - 0xac00) % 28;
    return jong === 0 ? "none" : jong === 8 ? "rieul" : "other";
  }
  if (/^\d/.test(token)) return numberFinal(token);
  // 대문자로 끝나는 약어(API, HTML)는 글자를 읽는다.
  if (/[A-Z]$/.test(token) && token === token.toUpperCase()) return letterFinal(token.at(-1)!);
  // 소문자 단어는 끝소리가 분명한 경우만 고른다: -ng·-n·-m 받침, -l은 ㄹ, a·i·o·u·y로 끝나면 받침 없음.
  // e는 묵음(home·phone·google)인지 소리 나는지 끝 글자로 알 수 없어 둘 다 적는다. 서버 worker/src/notify/josa.rs와 같은 규칙.
  const lower = token.toLowerCase();
  if (/(ng|n|m)$/.test(lower)) return "other";
  if (lower.endsWith("l")) return "rieul";
  if (/[aiouy]$/.test(lower)) return "none";
  return "unknown";
}

/** 이름 뒤에 받침에 맞는 조사를 붙여 돌려준다. 예: josa("장소 목록 보기", "이/가") → "장소 목록 보기가" */
export function josa(word: string, pair: JosaPair): string {
  const sound = finalSound(word);
  if (sound === "unknown") return word + both[pair];
  const [withFinal, withoutFinal] = pair.split("/");
  if (pair === "으로/로") return word + (sound === "other" ? withFinal : withoutFinal);
  return word + (sound === "none" ? withoutFinal : withFinal);
}
