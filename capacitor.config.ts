import type { CapacitorConfig } from "@capacitor/cli";

const appUrl = process.env.AMANA_APP_URL?.trim() || "http://localhost:3000";

const config: CapacitorConfig = {
  appId: "com.amana.app",
  appName: "أمانة",
  webDir: "mobile-shell",
  server: {
    url: appUrl,
    androidScheme: "https",
  },
  android: {
    allowMixedContent: appUrl.startsWith("http://"),
  },
};

export default config;
