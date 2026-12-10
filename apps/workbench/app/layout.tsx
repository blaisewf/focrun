import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter/wght.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Controller Studio",
  description: "Local motor controller configuration and simulation.",
  icons: { icon: { url: "/app-icon.svg", type: "image/svg+xml" } },
};

export const viewport: Viewport = {
  colorScheme: "dark",
  themeColor: "#090909",
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" className="dark" data-theme="dark"><body>{children}</body></html>;
}
