import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "Sabay: fair, per-leg carpool cost splitting";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          color: "white",
          background: "linear-gradient(135deg, #8200ff 0%, #814DB3 100%)",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 160, fontWeight: 700, lineHeight: 1 }}>
          Sabay
        </div>
        <div style={{ display: "flex", fontSize: 56, marginTop: 32 }}>
          Split the drive, not the friendship.
        </div>
        <div style={{ display: "flex", fontSize: 30, marginTop: 40, opacity: 0.85 }}>
          Per-leg cost split · driver-favored ratios · offline-ready PWA
        </div>
      </div>
    ),
    { ...size },
  );
}
