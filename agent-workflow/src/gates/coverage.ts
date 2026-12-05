import type { ContextResult } from "../ports.js";
import type { UnreadableLink } from "../state.js";
import { normalizeUrl } from "../tools/atlassianLinks.js";
import type { AtlassianLink } from "../tools/atlassianLinks.js";

const pageIdPattern = (id: string) => new RegExp(`(/pages/${id}(/|\\?|#|$)|pageId=${id}(&|#|$))`);

// Confluence links are the spec itself, so every one must come back with content. Jira links are
// background and best effort; a linked issue the user cannot open should not block the run.
export function findMissing(links: AtlassianLink[], jiraKey: string, result: ContextResult): UnreadableLink[] {
  const reason = (url: string, fallback: string) => result.unreadable.find((entry) => normalizeUrl(entry.url) === normalizeUrl(url))?.reason ?? fallback;
  const missing: UnreadableLink[] = [];

  for (const link of links.filter((entry) => entry.kind === "confluence")) {
    const covered = result.documents.some(
      (doc) =>
        doc.kind === "confluence" &&
        doc.content.trim().length > 0 &&
        (normalizeUrl(doc.requestedUrl ?? "") === normalizeUrl(link.url) || (link.id !== undefined && pageIdPattern(link.id).test(doc.url))),
    );
    if (!covered) missing.push({ url: link.url, reason: reason(link.url, "the page was not returned or had no content") });
  }

  if (jiraKey) {
    const covered = result.documents.some((doc) => doc.kind === "jira" && doc.content.trim().length > 0 && `${doc.url} ${doc.title}`.includes(jiraKey));
    if (!covered) missing.push({ url: jiraKey, reason: reason(jiraKey, "the Jira issue was not returned or had no content") });
  }
  return missing;
}
