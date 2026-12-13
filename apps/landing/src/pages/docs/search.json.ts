import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { createSearchEndpoint } from "@blaisewf/astro-docs/search";

export const GET: APIRoute = createSearchEndpoint(() => getCollection("docs"), {
  basePath: "/docs",
});
