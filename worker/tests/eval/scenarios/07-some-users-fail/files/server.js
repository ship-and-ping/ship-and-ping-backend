import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { getProfile } from "./profile.js";
import { users } from "./users.js";

export const app = createApp();

app.route("GET", "/api/members", () => users.map(({ id, nickname }) => ({ id, nickname })));

app.route("GET", "/api/members/:id/profile", ({ params }) => getProfile(Number(params.id)));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
