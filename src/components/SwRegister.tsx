"use client";
import { useEffect } from "react";
export function SwRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      void navigator.serviceWorker.getRegistrations()
        .then(async (registrations) => {
          await Promise.all(registrations.map((registration) => registration.unregister()));
          const keys = await caches.keys();
          await Promise.all(keys.filter((key) => key.startsWith("amana-")).map((key) => caches.delete(key)));
        })
        .catch((error: unknown) => console.error("Failed to clear the development service worker cache", error));
      return;
    }
    if (location.protocol === "https:" || location.hostname === "localhost") {
      navigator.serviceWorker.register("/sw.js")
        .catch((error: unknown) => console.error("Failed to register the Amana service worker", error));
    }
  }, []);
  return null;
}
