type Inline =
  | string
  | { tag: "br" }
  | { tag: "strong" | "em" | "code" | "sub" | "sup"; content: Inline[] }
  | { tag: "a"; href: string; content: Inline[] };

export type HelpBlock =
  | { kind: "paragraph"; content: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] };

export type ParameterHelp = {
  introduction: HelpBlock[];
  sections: { title: string; blocks: HelpBlock[] }[];
  text: string;
};

const discarded = new Set(["script", "style", "head", "template", "iframe", "object", "svg", "math"]);

function inline(node: Node): Inline[] {
  if (node.nodeType === Node.TEXT_NODE) return [node.textContent?.replace(/[\t\r\n]+/g, " ") ?? ""];
  if (!(node instanceof Element) || discarded.has(node.localName)) return [];
  if (node.localName === "br") return [{ tag: "br" }];
  const content = [...node.childNodes].flatMap(inline);
  if (node.localName === "a") {
    const href = node.getAttribute("href")?.trim();
    return href && /^https?:\/\//i.test(href) ? [{ tag: "a", href, content }] : content;
  }
  if (node.localName === "img") return [node.getAttribute("alt") ?? ""];
  if (bold(node)) return [{ tag: "strong", content }];
  if (node.localName === "i" || node.localName === "em" ||
    (node instanceof HTMLElement && node.style.fontStyle === "italic")) return [{ tag: "em", content }];
  if (node.localName === "code" || node.localName === "sub" || node.localName === "sup") return [{ tag: node.localName, content }];
  return content;
}

function bold(node: Element) {
  if (node.localName === "b" || node.localName === "strong") return true;
  if (!(node instanceof HTMLElement)) return false;
  const weight = node.style.fontWeight;
  return weight === "bold" || Number(weight) >= 600;
}

function plain(nodes: Inline[]): string {
  return inlineText(nodes).trim();
}

function inlineText(nodes: Inline[]): string {
  return nodes.map(node => typeof node === "string" ? node : node.tag === "br" ? "\n" : inlineText(node.content)).join("");
}

export function parseParameterHelp(html: string): ParameterHelp {
  const template = document.createElement("template");
  template.innerHTML = html;
  const result: ParameterHelp = { introduction: [], sections: [], text: "" };
  let blocks = result.introduction;
  const searchable: string[] = [];

  function paragraph(content: Inline[]) {
    const text = plain(content);
    if (!text) return;
    searchable.push(text);
    blocks.push({ kind: "paragraph", content });
  }

  function visit(parent: ParentNode) {
    for (const node of parent.childNodes) {
      if (!(node instanceof Element)) {
        paragraph(inline(node));
        continue;
      }
      const tag = node.localName;
      if (discarded.has(tag)) continue;
      if (["html", "body", "div", "table", "tbody"].includes(tag)) {
        visit(node);
      } else if (tag === "ul" || tag === "ol" || tag === "tr") {
        const items = [...node.children].map(element => inline(element)).filter(item => plain(item));
        if (items.length) {
          searchable.push(...items.map(plain));
          blocks.push({ kind: "list", ordered: tag === "ol", items });
        }
      } else {
        const content = inline(node);
        const title = plain(content);
        const heading = /^h[1-6]$/.test(tag) || tag === "p" && content.every(value =>
          typeof value === "string" ? !value.trim() : value.tag === "strong");
        if (title && heading) {
          blocks = [];
          result.sections.push({ title, blocks });
          searchable.push(title);
        } else {
          paragraph(content);
        }
      }
    }
  }
  visit(template.content);
  result.text = searchable.join("\n");
  return result;
}

export function helpExcerpt(help: ParameterHelp | undefined) {
  const block = help?.introduction[0] ?? help?.sections[0]?.blocks[0];
  if (!block) return "";
  const excerpt = block.kind === "paragraph" ? inlineText(block.content) : inlineText(block.items[0] ?? []);
  const text = excerpt.replace(/\s+/g, " ").trim();
  if (text.length <= 240) return text;
  return text.slice(0, 237).replace(/\s+\S*$/, "") + "…";
}
