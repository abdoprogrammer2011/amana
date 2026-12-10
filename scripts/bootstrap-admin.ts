import { randomUUID } from "node:crypto";
import { getPrivilegedDb } from "../src/server/db";
import { hashPassword } from "../src/server/auth";

async function bootstrapAdmin() {
  const username = process.env.PLATFORM_ADMIN_USERNAME?.trim();
  const password = process.env.PLATFORM_ADMIN_PASSWORD;
  const displayName = process.env.PLATFORM_ADMIN_NAME?.trim() || "مدير المنصة";
  if (!username || !password) throw new Error("Set PLATFORM_ADMIN_USERNAME and PLATFORM_ADMIN_PASSWORD before bootstrapping.");
  if (username.length > 64 || password.length < 16 || password.length > 200) {
    throw new Error("Platform admin username must be at most 64 characters and password must be 16-200 characters.");
  }
  const db = await getPrivilegedDb();
  const existing = (await db.query<{ id: string; role: string }>(
    "SELECT id, role FROM users WHERE username=$1",
    [username],
  ))[0];
  if (existing) {
    if (existing.role !== "super_admin" && existing.role !== "admin") {
      throw new Error("That username already belongs to a non-platform-admin account.");
    }
    if (existing.role === "admin") {
      await db.query("UPDATE users SET role='super_admin' WHERE id=$1", [existing.id]);
    }
    console.log("Platform administrator already exists; credentials were not changed.");
    return;
  }
  await db.query(
    `INSERT INTO users(id, username, password_hash, display_name, role, scope_node_id, must_change_password)
     VALUES ($1,$2,$3,$4,'super_admin','org-ministry-eg',false)`,
    [randomUUID(), username, hashPassword(password), displayName],
  );
  console.log("Platform administrator created.");
}

bootstrapAdmin().catch((error: unknown) => {
  console.error("Platform administrator bootstrap failed:", error);
  process.exitCode = 1;
});
