import { ImageResponse } from "next/og";
import logo from "@/public/logo_belanja.png";

export const runtime = "edge";
export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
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
          borderRadius: "20%",
        }}
      >
        <img
          src={logoUrl}
          width="404"
          height="404"
          style={{ objectFit: "contain" }}
        />
      </div>
    ),
    size
  );
}
