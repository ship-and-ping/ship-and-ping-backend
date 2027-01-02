import { HttpError } from "./http-kit.js";
import { isSlug } from "./slug.js";

const posts = new Map([["first-issue", { slug: "first-issue", title: "창간호" }]]);

export const listPosts = () => [...posts.values()];

export function addPost({ slug, title }) {
  if (!isSlug(slug)) throw new HttpError(400, "slug is not valid");
  const post = { slug, title };
  posts.set(slug, post);
  return post;
}
