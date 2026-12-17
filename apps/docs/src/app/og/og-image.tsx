import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export { getPageTitle } from "@/lib/page-titles";

async function loadArtwork() {
  const [geist, logo] = await Promise.all([
    readFile(join(process.cwd(), "public/Geist-Regular.ttf")),
    readFile(join(process.cwd(), "public/portless-dark.svg"), "base64"),
  ]);
  return { geist, logo: "data:image/svg+xml;base64," + logo };
}

let artwork: Awaited<ReturnType<typeof loadArtwork>> | undefined;

export async function renderOgImage(title: string) {
  const { geist, logo } = (artwork ??= await loadArtwork());

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        backgroundColor: "#0b130e",
        color: "#e2fee0",
        fontFamily: "Geist",
        padding: "60px 80px",
      }}
    >
      <img src={logo} alt="portless" width={230} height={62} />
      <div
        style={{
          display: "flex",
          flex: 1,
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          fontSize: 72,
          letterSpacing: "-0.02em",
          textAlign: "center",
          lineHeight: 1.2,
        }}
      >
        {title.split("\n").map((line, i) => (
          <span key={i}>{line}</span>
        ))}
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts: [{ name: "Geist", data: geist, style: "normal", weight: 400 }],
    }
  );
}
