import { createElement, type ReactNode } from "react";

import { Accordion } from "@/components/ui/accordion";
import { missingParameterDescription } from "@/lib/parameter-guidance";
import type { HelpBlock, ParameterHelp } from "@/lib/parameter-help";

function renderInline(nodes: Extract<HelpBlock, { kind: "paragraph" }>["content"]): ReactNode {
  return nodes.map((node, key) => {
    if (typeof node === "string") return node;
    if (node.tag === "br") return <br key={key} />;
    if (node.tag === "a") {
      return <a key={key} href={node.href} target="_blank" rel="noreferrer">{renderInline(node.content)}</a>;
    }
    return createElement(node.tag, { key }, renderInline(node.content));
  });
}

function Blocks({ blocks }: { blocks: HelpBlock[] }) {
  return <div className="studio-prose">
    {blocks.map((block, index) => {
      if (block.kind === "paragraph") return <p key={index}>{renderInline(block.content)}</p>;
      const List = block.ordered ? "ol" : "ul";
      return <List key={index}>{block.items.map((item, index) => <li key={index}>{renderInline(item)}</li>)}</List>;
    })}
  </div>;
}

function optionName(text: string) {
  return text.toLowerCase().replace(/\s*\([^)]*\)\s*$/, "").replace(/[^a-z0-9]/g, "");
}

export function ParameterDescription({ help, selected, compact = false, id }: {
  help: ParameterHelp | undefined;
  selected?: string;
  compact?: boolean;
  id?: string;
}) {
  if (!help?.text) return <p id={id} className="studio-prose">{missingParameterDescription}</p>;
  const selectedName = selected && optionName(selected);
  const activeSection = selectedName
    ? help.sections.find(section => optionName(section.title) === selectedName && section.blocks.length)
    : undefined;
  const intro = help.introduction;
  const short = intro.length ? intro.slice(0, compact ? 1 : 2) : [];
  const continued = intro.slice(short.length);
  const otherSections = help.sections.filter(section => section !== activeSection);
  const firstSection = !short.length && !activeSection ? otherSections[0] : undefined;
  const remaining = firstSection ? otherSections.slice(1) : otherSections;
  const visible = activeSection ?? firstSection;

  return <div className="space-y-2.5">
    <div id={id} className="space-y-2.5">
      {short.length ? <Blocks blocks={short} /> : null}
      {visible ? <div className="studio-option-note">
        <p className="font-semibold">{visible.title}</p>
        {visible.blocks.length ? <Blocks blocks={visible.blocks} /> : null}
      </div> : null}
    </div>
    {continued.length || remaining.length ? <Accordion
      title={activeSection && !continued.length ? "Other option descriptions" : "More about this setting"}
      detail={remaining.length > 1 ? remaining.length : undefined}
      className="rounded-lg border border-border">
      <div className="space-y-3 border-t border-border p-3 sm:p-4">
        {continued.length ? <Blocks blocks={continued} /> : null}
        {remaining.length ? <div className="studio-help-sections">
          {remaining.map(({ title, blocks }, index) => <div key={index} className="min-w-0 space-y-1.5 rounded-lg border border-border bg-background/45 p-3">
            <p className="text-sm font-semibold">{title}</p>
            {blocks.length ? <Blocks blocks={blocks} /> : null}
          </div>)}
        </div> : null}
      </div>
    </Accordion> : null}
  </div>;
}
