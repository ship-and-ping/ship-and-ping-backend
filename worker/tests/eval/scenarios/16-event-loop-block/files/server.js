import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { addPost, listPosts } from "./posts.js";

export const app = createApp();

app.route("GET", "/api/posts", () => listPosts());

app.route("POST", "/api/posts", ({ body }) => addPost(body));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
