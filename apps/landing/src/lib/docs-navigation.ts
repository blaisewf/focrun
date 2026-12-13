export interface DocLink {
  label: string;
  href: string;
}

export interface DocGroup {
  title: string;
  items: DocLink[];
}

export const DOC_GROUPS: DocGroup[] = [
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
];

export const DOC_PAGES: DocLink[] = DOC_GROUPS.flatMap((group) => group.items);

export function docHrefFromId(id: string): string {
  const clean = id.replace(/\/index$/, "").replace(/^index$/, "");
  return clean ? `/docs/${clean}/` : "/docs/";
}
