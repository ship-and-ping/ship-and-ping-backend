import { HttpError } from "./http-kit.js";
import { users } from "./users.js";

function maskPhone(phone) {
  if (!phone) return null;
  return phone.slice(0, 3) + "-****-" + phone.slice(-4);
}

export function getProfile(id) {
  const user = users.find(item => item.id === id);
  if (!user) throw new HttpError(404, "user not found");
  return { id: user.id, nickname: user.nickname, phone: maskPhone(user.phone), joinedBy: user.joinedBy };
}
