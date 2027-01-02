// joinedBy: phone은 전화번호 가입, social은 소셜 로그인 가입
export const users = Array.from({ length: 48 }, (_, n) => {
  const social = n % 8 === 5;
  return {
    id: n + 1,
    nickname: "이웃" + (n + 1),
    joinedBy: social ? "social" : "phone",
    phone: social ? null : "000" + String(10000000 + n),
  };
});
