import type { Metadata, Viewport } from "next";
import NetworkStatus from "@/components/network-status";
import "./globals.css";

export const metadata: Metadata = {
  title: "BELANJA",
  applicationName: "BELANJA",
  description: "Aplikasi operasional BELANJA.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [{ url: "/icon", sizes: "512x512", type: "image/png" }],
    // Use the original static PNG directly for iOS Add to Home Screen.
    // This avoids iOS falling back to the generic Next.js letter icon.
    apple: [{ url: "/logo_belanja.png", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "BELANJA",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id">
      <body>
        <NetworkStatus />
        {children}
      </body>
    </html>
  );
}
