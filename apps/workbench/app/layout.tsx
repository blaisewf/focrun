import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter/wght.css";
import { publicUrl } from "@/lib/public-url";
import "./globals.css";

export const metadata: Metadata = {
  title: "Controller Studio",
  description: "Local-first VESC motor controller workbench for configuration, telemetry, detection, flashing, and scripting.",
  manifest: publicUrl("/manifest.webmanifest"),
  appleWebApp: {
    capable: true,
    title: "Controller Studio",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: { url: publicUrl("/app-icon.svg"), type: "image/svg+xml" },
    apple: { url: publicUrl("/install-icons/studio-180.png"), type: "image/png", sizes: "180x180" },
  },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#090909",
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" className="dark" data-theme="dark"><body>{children}</body></html>;
}
