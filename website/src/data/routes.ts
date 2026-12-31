// Every route gets output, link, dark contrast and responsive checks. Extra
// coverage is cumulative: smoke (including axe), visual QA, then Lighthouse.
type Coverage = "standard" | "smoke" | "visual" | "lighthouse";
type Page = readonly [slug: string, label: string, coverage: Coverage];

const groups = [
  {
    label: "Get started",
    pages: [
      ["getting-started", "Install and run", "lighthouse"],
      ["getting-started/trello-api-key", "Trello API key", "standard"],
      ["getting-started/clients", "Set up your MCP client", "visual"],
      ["getting-started/compatibility", "Compatibility", "smoke"],
      ["getting-started/docker", "Docker Compose", "standard"],
      ["getting-started/http", "Streamable HTTP", "standard"],
      ["getting-started/stdio", "stdio", "standard"],
    ],
  },
  {
    label: "Guides",
    pages: [
      ["guides/how-it-works", "How it works", "lighthouse"],
      ["guides/workflows", "Workflows", "standard"],
      ["guides/security", "Security & Data", "smoke"],
      ["guides/operations", "Operations", "standard"],
      ["guides/troubleshooting", "Troubleshooting", "standard"],
      ["guides/faq", "FAQ", "standard"],
    ],
  },
  {
    label: "Reference",
    pages: [
      ["reference", "Overview", "smoke"],
      ["reference/configuration", "Configuration", "standard"],
      ["reference/tools", "Tool catalog", "lighthouse"],
      ["reference/api-coverage", "API coverage", "standard"],
      ["reference/contributing", "Contributing", "standard"],
      ["reference/reporting-issues", "Reporting issues and support", "smoke"],
      ["reference/security-policy", "Security policy", "standard"],
    ],
  },
] as const satisfies readonly { label: string; pages: readonly Page[] }[];

export const SIDEBAR = groups.map(({ label, pages }) => ({
  label,
  items: pages.map(([slug, label]) => ({ slug, label })),
}));

export const PRIMARY_NAVIGATION = SIDEBAR.flatMap(({ items }) =>
  items.map(({ slug, label }) => [label, `/${slug}/`] as const),
);

const routes = [
  { path: "/", name: "home", coverage: "lighthouse" },
  ...groups.flatMap(({ pages }) =>
    pages.map(([slug, , coverage]) => ({
      path: `/${slug}/` as const,
      name: slug.slice(slug.lastIndexOf("/") + 1),
      coverage,
    })),
  ),
  { path: "/404.html", name: "404", coverage: "smoke" },
] as const;

export const PUBLIC_ROUTES = routes.map(({ path }) => path);
export const REPRESENTATIVE_ACCESSIBILITY_ROUTES = routes
  .filter(({ coverage }) => coverage !== "standard")
  .map(({ path }) => path);
export const VISUAL_ROUTES = routes.filter(
  ({ coverage }) => coverage === "visual" || coverage === "lighthouse",
);
export const LIGHTHOUSE_ROUTES = routes.filter(
  ({ coverage }) => coverage === "lighthouse",
);
