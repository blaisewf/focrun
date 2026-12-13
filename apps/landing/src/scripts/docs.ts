interface SearchEntry {
  title: string;
  description: string;
  href: string;
  section: string;
  headings: string[];
  body: string;
}

const searchDialog = document.querySelector<HTMLDialogElement>("#docs-search");
const searchInput = document.querySelector<HTMLInputElement>("#docs-search-input");
const searchResults = document.querySelector<HTMLUListElement>("#docs-search-results");
const searchStatus = document.querySelector<HTMLElement>("#docs-search-status");
const searchTrigger = document.querySelector<HTMLButtonElement>("[data-open-search]");

const drawer = document.querySelector<HTMLDialogElement>("#docs-navigation");
const drawerTrigger = document.querySelector<HTMLButtonElement>("[data-open-navigation]");
const desktopMq = matchMedia("(min-width: 1024px)");

// Mobile drawer management
const syncDrawer = () => {
  if (desktopMq.matches && drawer?.open) drawer.close();
  drawerTrigger?.setAttribute("aria-expanded", "false");
};
syncDrawer();
desktopMq.addEventListener("change", syncDrawer);

drawerTrigger?.addEventListener("click", () => {
  if (desktopMq.matches || !drawer || drawer.open) return;
  drawer.showModal();
  drawerTrigger.setAttribute("aria-expanded", "true");
});
document.querySelector("[data-close-navigation]")?.addEventListener("click", () => drawer?.close());
drawer?.addEventListener("close", () => drawerTrigger?.setAttribute("aria-expanded", "false"));
drawer?.addEventListener("click", (event) => {
  if (event.target === drawer) drawer.close();
  if (event.target instanceof Element && event.target.closest("a[href]")) drawer.close();
});

// Mobile ToC dropdown auto-close
const mobileToc = document.querySelector<HTMLDetailsElement>(".docs-mobile-toc");
mobileToc?.addEventListener("click", (event) => {
  if (event.target instanceof Element && event.target.closest("a")) mobileToc.open = false;
});
document.addEventListener("click", (event) => {
  if (mobileToc && event.target instanceof Node && !mobileToc.contains(event.target)) {
    mobileToc.open = false;
  }
});

// Keyboard shortcut label (⌘K vs Ctrl K)
const kbd = searchTrigger?.querySelector("kbd");
if (kbd) {
  kbd.textContent = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";
}

// Lazy-loaded static search index
let indexCache: SearchEntry[] | null = null;
async function loadIndex(): Promise<SearchEntry[]> {
  if (indexCache) return indexCache;
  try {
    const res = await fetch("/docs/search.json");
    if (!res.ok) return [];
    indexCache = (await res.json()) as SearchEntry[];
    return indexCache;
  } catch {
    return [];
  }
}

function renderResults(entries: SearchEntry[], query: string) {
  if (!searchResults || !searchStatus) return;
  const q = query.trim().toLowerCase();
  if (!q) {
    searchStatus.textContent = "Type to search guides, VESC protocols, and focrun CLI commands.";
    searchResults.innerHTML = entries
      .slice(0, 6)
      .map(
        (item) =>
          `<li><a href="${item.href}" class="block rounded-lg px-3 py-2.5 transition-colors hover:bg-[#191920]"><div class="flex items-center justify-between gap-2"><span class="text-sm font-medium text-[#fafafa]">${item.title}</span><span class="font-mono text-[10px] text-[#71717a]">${item.section}</span></div><p class="mt-0.5 line-clamp-1 text-xs text-[#9b9ba6]">${item.description}</p></a></li>`,
      )
      .join("");
    return;
  }

  const terms = q.split(/\s+/).filter(Boolean);
  const scored = entries
    .map((entry) => {
      const titleL = entry.title.toLowerCase();
      const headL = entry.headings.join(" ").toLowerCase();
      const descL = entry.description.toLowerCase();
      const bodyL = entry.body.toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (titleL.includes(term)) score += 10;
        if (headL.includes(term)) score += 5;
        if (descL.includes(term)) score += 3;
        if (bodyL.includes(term)) score += 1;
      }
      return { entry, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  if (scored.length === 0) {
    searchStatus.textContent = `No documentation pages matched "${query.trim()}".`;
    searchResults.innerHTML = "";
    return;
  }

  searchStatus.textContent = `${scored.length} matching ${scored.length === 1 ? "page" : "pages"}`;
  searchResults.innerHTML = scored
    .map(
      ({ entry }) =>
        `<li><a href="${entry.href}" class="block rounded-lg px-3 py-2.5 transition-colors hover:bg-[#191920]"><div class="flex items-center justify-between gap-2"><span class="text-sm font-medium text-[#fafafa]">${entry.title}</span><span class="font-mono text-[10px] text-[#71717a]">${entry.section}</span></div><p class="mt-0.5 line-clamp-2 text-xs text-[#9b9ba6]">${entry.description}</p></a></li>`,
    )
    .join("");
}

async function openSearch() {
  if (!searchDialog || !searchInput) return;
  if (drawer?.open) drawer.close();
  if (!searchDialog.open) searchDialog.showModal();
  searchTrigger?.setAttribute("aria-expanded", "true");
  searchInput.focus();
  const entries = await loadIndex();
  renderResults(entries, searchInput.value);
}

searchTrigger?.addEventListener("click", () => void openSearch());
document.querySelector("[data-close-search]")?.addEventListener("click", () => searchDialog?.close());
searchDialog?.addEventListener("close", () => searchTrigger?.setAttribute("aria-expanded", "false"));
searchDialog?.addEventListener("click", (event) => {
  if (event.target === searchDialog) searchDialog.close();
});
searchInput?.addEventListener("input", async () => {
  const entries = await loadIndex();
  renderResults(entries, searchInput.value);
});
window.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (searchDialog?.open) searchDialog.close();
    else void openSearch();
  }
});

// Wrap every code block with a crisp language + Copy header bar (never overlaps code on mobile)
document.querySelectorAll<HTMLPreElement>(".docs-prose pre").forEach((pre) => {
  const wrap = document.createElement("div");
  wrap.className = "docs-code-wrap";
  const bar = document.createElement("div");
  bar.className = "docs-code-bar";
  const lang = document.createElement("span");
  lang.textContent = pre.dataset.language || "shell";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "docs-copy-btn";
  btn.textContent = "Copy";
  btn.setAttribute("aria-label", "Copy code to clipboard");
  btn.addEventListener("click", async () => {
    const code = pre.querySelector("code")?.textContent ?? pre.textContent ?? "";
    try {
      await navigator.clipboard.writeText(code.trimEnd());
      btn.textContent = "Copied";
      window.setTimeout(() => {
        btn.textContent = "Copy";
      }, 1500);
    } catch {
      btn.textContent = "Failed";
    }
  });

  bar.append(lang, btn);
  pre.parentNode?.insertBefore(wrap, pre);
  wrap.append(bar, pre);
});

// Desktop scroll-spy for right-hand "On this page" ToC
const tocLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>(".docs-toc a[href^='#']"));
if (tocLinks.length > 0 && "IntersectionObserver" in window) {
  const headings = tocLinks
    .map((link) => document.getElementById(link.getAttribute("href")!.slice(1)))
    .filter((el): el is HTMLElement => el !== null);

  const setActive = (id: string) => {
    tocLinks.forEach((link) => {
      link.setAttribute("data-active", String(link.getAttribute("href") === `#${id}`));
    });
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          setActive(entry.target.id);
          break;
        }
      }
    },
    { rootMargin: "-15% 0px -75% 0px", threshold: 0 },
  );
  headings.forEach((h) => observer.observe(h));
  if (headings[0]) setActive(headings[0].id);
}
