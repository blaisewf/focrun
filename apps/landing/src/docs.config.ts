import { createDocsConfig } from "@blaisewf/astro-docs";

const STUDIO_URL =
  import.meta.env.PUBLIC_STUDIO_URL || "https://focrun.app.pascalaznar.tech";
const SITE_URL =
  import.meta.env.PUBLIC_SITE_URL || "https://focrun.pascalaznar.tech";
const REPO_URL = "https://github.com/blaisewf/focrun";

export const docsConfig = createDocsConfig({
  siteName: "Focrun",
  badge: "Docs",
  basePath: "/docs",
  homeHref: "/",
  siteUrl: SITE_URL,
  logo: {
    src: "/app-icon.svg",
    alt: "Focrun",
    width: 24,
    height: 24,
  },
  favicon: "/app-icon.svg",
  headerLinks: [
    { label: "Home", href: "/", desktopOnly: true },
    {
      label: "GitHub",
      href: REPO_URL,
      external: true,
      icon: "github",
      desktopOnly: true,
    },
    { label: "Launch App", href: STUDIO_URL, primary: true },
  ],
  navigation: [
    {
      title: "Getting Started",
      items: [
        { label: "Introduction", href: "/docs/" },
        { label: "Installation & Platforms", href: "/docs/installation/" },
        { label: "Connecting Hardware", href: "/docs/connections/" },
      ],
    },
    {
      title: "Focrun Workbench App",
      items: [
        { label: "Configuration & Safe Writes", href: "/docs/app/configuration/" },
        { label: "Motor Setup, FOC & Inputs", href: "/docs/app/foc-and-setup/" },
        { label: "Firmware, Bootloaders & SWD", href: "/docs/app/firmware-and-swd/" },
        { label: "Telemetry, Waveforms & SD", href: "/docs/app/telemetry-and-logs/" },
        { label: "LispBM, Packages & QML", href: "/docs/app/lisp-and-qml/" },
      ],
    },
    {
      title: "Command Line (focrun)",
      items: [
        { label: "CLI Quick Start", href: "/docs/cli/overview/" },
        { label: "Command Reference", href: "/docs/cli/commands/" },
        { label: "Scripting & Fleet Automation", href: "/docs/cli/automation/" },
      ],
    },
  ],
  search: {
    provider: "json",
    endpoint: "/docs/search.json",
    placeholder: "Search: focrun config, All-CAN FOC, SWD, USB serial…",
    emptyStatus: "Type to search guides, VESC protocols, and focrun CLI commands.",
  },
  ai: {
    runtime: "browser",
    browserModel: "auto",
    contextSearchEndpoint: "/docs/search.json",
    position: "bottom-right",
    mode: "popover",
    buttonLabel: "Ask AI",
    title: "Focrun Docs AI",
    accent: "#22d3ee",
    welcomeMessage:
      "Ask anything about Focrun configuration, All-CAN FOC setup, SWD recovery, telemetry, or CLI commands. Runs 100% locally in your browser.",
    suggestedQuestions: [
      "How do I run All-CAN FOC detection safely?",
      "How do I connect over USB, BLE, or TCP Hub?",
      "What commands are available in the focrun CLI?",
    ],
  },
  editUrlBase: `${REPO_URL}/edit/main/apps/landing/src/content/docs`,
  footerNote: "Focrun · GPL-3.0-or-later",
  tocCallout: {
    title: "Try without hardware",
    body: "Run focrun sim locally to launch a virtual dual-ESC VESC controller.",
    href: "/docs/cli/overview/",
    linkLabel: "CLI quick start →",
  },
  theme: {
    bg: "#030508",
    surface: "#090d13",
    surfaceElevated: "#0e141d",
    accent: "#22d3ee",
    accentText: "#030508",
    radius: "8px",
  },
});
