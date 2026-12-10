import { FileTransfer } from "@capacitor/file-transfer";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { registerPlugin } from "@capacitor/core";

export type AppRelease = {
  tag_name: string;
  name?: string;
  body?: string;
  html_url: string;
  assets: { name: string; browser_download_url: string }[];
};

type ApkInstaller = {
  installApk(options: { filePath: string }): Promise<void>;
};

const CACHE_NAME = "amana-mobile-update";
const RELEASE_PAGE_PREFIX = "https://github.com/abdoprogrammer2011/amana/releases/";
const RELEASE_ASSET_PREFIX = `${RELEASE_PAGE_PREFIX}download/`;
const Installer = registerPlugin<ApkInstaller>("AmanaInstaller");

function isAppRelease(value: unknown): value is AppRelease {
  if (typeof value !== "object" || value === null) return false;
  const release = value as Record<string, unknown>;
  return typeof release.tag_name === "string"
    && typeof release.html_url === "string"
    && release.html_url.startsWith(RELEASE_PAGE_PREFIX)
    && Array.isArray(release.assets)
    && release.assets.every((asset: unknown) =>
      typeof asset === "object"
      && asset !== null
      && "name" in asset
      && typeof asset.name === "string"
      && asset.name.toLowerCase().endsWith(".apk")
      && "browser_download_url" in asset
      && typeof asset.browser_download_url === "string"
      && asset.browser_download_url.startsWith(RELEASE_ASSET_PREFIX),
    );
}

export function versionParts(version: string) {
  return version.replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewerVersion(latest: string, current: string) {
  const left = versionParts(latest);
  const right = versionParts(current);
  for (let index = 0; index < 3; index += 1) {
    if ((left[index] ?? 0) !== (right[index] ?? 0)) return (left[index] ?? 0) > (right[index] ?? 0);
  }
  return false;
}

export async function getLatestRelease() {
  let cached: AppRelease | null = null;
  try {
    if ("caches" in window) {
      const cache = await caches.open(CACHE_NAME);
      const response = await cache.match("/latest-release");
      if (response) {
        const value: unknown = await response.json();
        if (isAppRelease(value)) cached = value;
      }
    }
  } catch {
    cached = null;
  }

  try {
    const response = await fetch("/api/mobile/release", {
      cache: "no-store",
    });
    if (!response.ok) {
      if (cached) return cached;
      throw new Error("release_unavailable");
    }

    const value: unknown = await response.json();
    if (!isAppRelease(value)) throw new Error("invalid_release_response");
    if ("caches" in window) {
      try {
        const cache = await caches.open(CACHE_NAME);
        await cache.put("/latest-release", new Response(JSON.stringify(value), {
          headers: { "Content-Type": "application/json" },
        }));
      } catch {
        // A successful network response remains usable when Cache API storage is unavailable.
      }
    }
    return value;
  } catch (cause) {
    if (cached) return cached;
    throw cause;
  }
}

export async function downloadAndInstallApk(asset: AppRelease["assets"][number]) {
  if (!asset.browser_download_url.startsWith(RELEASE_ASSET_PREFIX) || !asset.name.toLowerCase().endsWith(".apk")) {
    throw new Error("invalid_release_asset");
  }

  const fileName = `amana-update-${asset.name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
  const target = await Filesystem.getUri({ directory: Directory.Cache, path: fileName });
  await FileTransfer.downloadFile({
    url: asset.browser_download_url,
    path: target.uri,
    progress: false,
  });
  await Installer.installApk({ filePath: target.uri });
}
