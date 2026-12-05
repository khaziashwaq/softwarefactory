export interface AtlassianLink {
  kind: "confluence" | "jira";
  url: string;
  // Page id for Confluence, issue key for Jira, when the URL carries one.
  id?: string;
}

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

// Cloud sites live on *.atlassian.net; self-hosted or vanity domains are added through ATLASSIAN_HOSTS.
export function atlassianHosts(extra = process.env.ATLASSIAN_HOSTS ?? ""): (host: string) => boolean {
  const custom = extra.split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  return (host) => host.endsWith(".atlassian.net") || custom.includes(host);
}

function classify(url: string): AtlassianLink | undefined {
  const parsed = new URL(url);
  const path = parsed.pathname;
  if (path.startsWith("/wiki")) {
    const id = path.match(/\/pages\/(\d+)/)?.[1] ?? parsed.searchParams.get("pageId") ?? undefined;
    return { kind: "confluence", url, id };
  }
  const key = path.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/)?.[1] ?? parsed.searchParams.get("selectedIssue") ?? undefined;
  return key ? { kind: "jira", url, id: key } : undefined;
}

// Finds every Confluence page and Jira issue the ticket points to, so none can be silently skipped.
export function extractAtlassianLinks(text: string, isAtlassianHost = atlassianHosts()): AtlassianLink[] {
  const seen = new Set<string>();
  const links: AtlassianLink[] = [];
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(TRAILING_PUNCTUATION, "");
    if (seen.has(url) || !isAtlassianHost(hostOf(url))) continue;
    seen.add(url);
    const link = classify(url);
    if (link) links.push(link);
  }
  return links;
}

export const normalizeUrl = (url: string) => url.trim().replace(/[#/]+$/, "").toLowerCase();
