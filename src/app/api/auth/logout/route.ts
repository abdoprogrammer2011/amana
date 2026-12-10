import { ACTIVE_COMMITTEE_COOKIE, json, route, SESSION_COOKIE } from "@/server/auth";
export const POST = route(async () => {
  const res = json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  res.cookies.delete(ACTIVE_COMMITTEE_COOKIE);
  return res;
});
