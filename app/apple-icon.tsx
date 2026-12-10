import { ImageResponse } from "next/og";
import logo from "@/public/logo_belanja.png";

export const runtime = "edge";
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  const baseUrl = process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : "http://localhost:3000";
  const logoUrl = new URL(logo.src, baseUrl).toString();

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#000000",
        }}
      >
        <img
          src={logoUrl}
          width="148"
          height="148"
          style={{ objectFit: "contain" }}
        />
      </div>
    ),
    size
  );
}
