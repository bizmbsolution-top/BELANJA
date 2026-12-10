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
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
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
