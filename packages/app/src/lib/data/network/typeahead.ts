const TYPEAHEAD_URL = "https://typeahead.cove.town/xrpc/town.cove.actor.searchActorsTypeahead";

/**
 * Queries the public typeahead index for Atmosphere handles matching the typed prefix
 * (issue #562). Returns an empty list while offline or when the service is unreachable.
 */
export async function fetchTypeaheadHandles(typed: string, signal?: AbortSignal): Promise<string[]> {
  try {
    const res = await fetch(`${TYPEAHEAD_URL}?q=${encodeURIComponent(typed)}&limit=5`, { signal });
    if (!res.ok) return [];
    const data = (await res.json()) as { actors?: { handle?: string }[] };
    return (data.actors ?? []).map((actor) => actor.handle ?? "").filter(Boolean);
  } catch {
    // Offline, aborted or service down: the caller keeps the suggestions already shown
    return [];
  }
}
