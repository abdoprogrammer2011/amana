import { HttpError, json, route } from "@/server/auth";

export const revalidate = 300;

export const GET = route(async () => {
  const response = await fetch("https://api.github.com/repos/abdoprogrammer2011/amana/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
    next: { revalidate },
  });
  if (response.status === 404) throw new HttpError(404, "release_not_found");
  if (!response.ok) throw new HttpError(502, "release_service_unavailable");

  const release = await response.json() as {
    tag_name?: unknown;
    name?: unknown;
    body?: unknown;
    html_url?: unknown;
    assets?: unknown;
  };
  if (typeof release.tag_name !== "string" || typeof release.html_url !== "string" || !Array.isArray(release.assets)) {
    throw new HttpError(502, "invalid_release_response");
  }
  const assets = release.assets.filter((asset): asset is { name: string; browser_download_url: string } =>
    typeof asset === "object"
    && asset !== null
    && "name" in asset
    && typeof asset.name === "string"
    && asset.name.toLowerCase().endsWith(".apk")
    && "browser_download_url" in asset
    && typeof asset.browser_download_url === "string"
    && asset.browser_download_url.startsWith("https://github.com/abdoprogrammer2011/amana/releases/download/"),
  );
  return json({
    tag_name: release.tag_name,
    name: typeof release.name === "string" ? release.name : "",
    body: typeof release.body === "string" ? release.body : "",
    html_url: release.html_url,
    assets,
  });
});
