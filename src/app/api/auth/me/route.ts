import { NextRequest } from "next/server";
import { currentUser, json, route } from "@/server/auth";
export const GET = route(async (req: NextRequest) => {
  const u = await currentUser(req);
  return u ? json({ user: u }) : json({ error: "unauthenticated" }, 401);
});
