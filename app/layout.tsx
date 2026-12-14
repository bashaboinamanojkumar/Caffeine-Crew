import "./globals.css";
import type { Metadata, Viewport } from "next";

export const metadata: Metadata = { title: "Personal agent", description: "Chores in a real browser, with you in the loop." };
// viewportFit cover: the page draws under the notch and home bar; the header and tab bar pad themselves with env(safe-area-inset-*).
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#eef0f8" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
