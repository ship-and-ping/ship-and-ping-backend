// 영문 소문자와 숫자를 쓰고 사이에 - 를 넣을 수 있다.
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/;

export const isSlug = value => typeof value === "string" && value.length <= 80 && SLUG.test(value);
