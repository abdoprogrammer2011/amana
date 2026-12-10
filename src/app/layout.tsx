import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { SwRegister } from "@/components/SwRegister";
import { AppUpdater } from "@/components/AppUpdater";

const cairo = localFont({
  src: [
    { path: "../../assets/fonts/Cairo_400Regular.ttf", weight: "400" },
    { path: "../../assets/fonts/Cairo_700Bold.ttf", weight: "700" },
  ],
  variable: "--font-cairo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "أمانة | Amana",
  description: "هوية رقمية موقّعة لورقة الإجابة وسلسلة عهدة لا يمكن تغييرها",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icons/icon.svg", apple: "/icons/icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#F3F5FF", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" className={cairo.variable}>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Amiri:ital,wght@0,400;0,700;1,400;1,700&family=Rakkas&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-dvh text-text antialiased">
        <SwRegister />
        <AppUpdater />
        {children}
      </body>
    </html>
  );
}
