import type { EnvironmentId, ThreadId } from "@tabs/contracts";

const threadReferencePattern = /\[([^\[\]\r\n]+)\]\(<\/([^/<>?#]+)\/([^/<>?#]+)#conversation>\)/g;

export function composerThreadReference(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: string,
): string {
  const label = title
    .replace(/[[\]\\\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const path = `/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  return `[${label || "Conversation"}](<${path}#conversation>)`;
}

export function* composerThreadReferences(text: string) {
  for (const match of text.matchAll(threadReferencePattern)) {
    const [source, title, environment, thread] = match;
    if (!title || !environment || !thread) continue;
    try {
      yield {
        start: match.index,
        end: match.index + source.length,
        source,
        title,
        environmentId: decodeURIComponent(environment),
        threadId: decodeURIComponent(thread),
      };
    } catch {
      // Keep malformed references as text.
    }
  }
}
