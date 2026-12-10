import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { route } from "@/server/auth";

describe("API route infrastructure errors", () => {
  it("returns a safe service-unavailable response for DNS lookup failures", async () => {
    const error = Object.assign(new Error("getaddrinfo failed"), {
      code: "ENOENT",
      syscall: "getaddrinfo",
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const handler = route(async () => { throw error; });
      const response = await handler(new NextRequest("http://localhost/api/test"));

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: "database_unavailable" });
      expect(log).toHaveBeenCalledWith("database DNS resolution failed", "ENOENT");
    } finally {
      log.mockRestore();
    }
  });
});
