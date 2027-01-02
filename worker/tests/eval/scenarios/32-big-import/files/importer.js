import { HttpError } from "./http-kit.js";

const LIMIT = 200000;
export const saved = [];

/** 한 줄에 단어 하나. 겹친 단어는 한 번만 넣는다. */
export function importWords(text) {
  const words = String(text ?? "").split("\n").map(line => line.trim()).filter(Boolean);
  if (words.length > LIMIT) throw new HttpError(413, "too many words");
  const unique = [];
  for (const word of words) {
    if (!unique.includes(word)) unique.push(word);
  }
  saved.length = 0;
  for (const word of unique) saved.push(word);
  return { received: words.length, added: unique.length };
}
