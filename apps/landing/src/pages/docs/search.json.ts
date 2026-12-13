import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { docHrefFromId } from "../../lib/docs-navigation";

export const GET: APIRoute = async () => {
  const entries = await getCollection("docs");
  const index = entries
    .sort((a, b) => (a.data.order ?? 999) - (b.data.order ?? 999))
    .map((entry) => {
      const raw = entry.body ?? "";
      const headings = Array.from(raw.matchAll(/^#{2,3}\s+(.+)$/gm)).map((m) => m[1].trim());
      const body = raw
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/[#>*`|_\-\[\]()]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 1400);
      return {
        title: entry.data.title,
        description: entry.data.description,
        href: docHrefFromId(entry.id),
        section: entry.data.section ?? "Documentation",
        headings,
        body,
      };
    });

  return new Response(JSON.stringify(index), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
