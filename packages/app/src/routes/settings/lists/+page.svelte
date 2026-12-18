<script lang="ts">
  /**
   * The bookmark lists, on their own page (issue #623): renaming, deleting, and the climbs they
   * hold. The entries are resolved against the local database for their names and pages.
   */
  import { resolve } from "$app/paths";
  import { atproto, UndoableListDelete, UndoableListItemRemove, type LocalListEntry } from "#lib/data/network/atproto.svelte.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import PendingSyncBadge from "#components/pending-sync-badge.svelte";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { showToast } from "#components/toasts.svelte.js";

  const appState = getAppState();

  /** Deletes a list with an undo toast and ctrl+z support (issue #489) */
  function deleteListWithUndo(list: LocalListEntry) {
    appState.undoStack.do(new UndoableListDelete(list));
    showToast("List deleted", {
      detail: `${list.name} can be restored.`,
      timeout: 6000,
      actions: [{ label: "Restore", onclick: () => appState.undoStack.undo() }],
    });
  }

  /** Removes a climb from a list with an undo toast and ctrl+z support (issue #573) */
  function removeListItemWithUndo(list: LocalListEntry, item: LocalListEntry["items"][number]) {
    appState.undoStack.do(new UndoableListItemRemove(list, item));
    showToast("Removed from the list", {
      detail: `${resolvedRefs[`${item.type}-${item.id}`]?.name ?? `${item.type}/${item.id}`} can be restored.`,
      timeout: 6000,
      actions: [{ label: "Restore", onclick: () => appState.undoStack.undo() }],
    });
  }

  interface ResolvedRef {
    slug: string;
    name?: string;
  }
  let resolvedRefs = $state<Record<string, ResolvedRef>>({});

  const refKey = (subject: { type: string; id: number }) => `${subject.type}-${subject.id}`;
  const osmRefs = $derived([
    ...new Set(atproto.lists.flatMap((list) => list.items.map((item) => refKey(item)))),
  ]);

  $effect(() => {
    const refs = osmRefs;
    if (!localDb.ready || refs.length === 0) return;
    let cancelled = false;
    void localDb.getByOsmRefs(refs).then((entries) => {
      if (cancelled) return;
      resolvedRefs = Object.fromEntries(
        Object.entries(entries).map(([ref, entry]) => {
          const tags = "tags" in entry.data ? (entry.data.tags ?? {}) : {};
          return [ref, { slug: entry.slug, name: tags.name }];
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  });

  function refHref(type: string, id: number): string {
    const resolved = resolvedRefs[`${type}-${id}`];
    return resolved
      ? resolve("/world/[...slug]", { slug: resolved.slug })
      : `${resolve("/world/[...slug]", { slug: "" })}?id=${type}-${id}`;
  }

  /** Inline rename of a bookmark list (issue #382): the uri of the list being renamed */
  let editingListUri = $state<string>();
  let editName = $state("");

  function commitRename(list: (typeof atproto.lists)[number]) {
    const name = editName.trim();
    if (editingListUri !== list.uri) return;
    editingListUri = undefined;
    if (name && name !== list.name) void atproto.updateList(list, { name });
  }

  /** Moves a list between the private space and the public repository (issue #644) */
  async function toggleVisibility(list: LocalListEntry) {
    try {
      await atproto.setListPublic(list, !atproto.isListPublic(list));
    } catch (error) {
      console.error("Could not change the list visibility", error);
      showToast("Could not change the list visibility", { detail: `${error}` });
    }
  }
</script>

<section class="flex flex-col gap-4 border-t py-6" aria-label="Bookmark lists">
  <div>
    <h2 class="font-medium">Lists</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      Groups of climbs saved on your Atmosphere account. New lists are private — make one public
      with the globe button. Add climbs to a list with the list button next to the bookmark of a
      climb.
    </p>
  </div>

  {#if atproto.lists.length === 0}
    <p class="text-sm text-muted-foreground">
      No lists yet. Create one from any climb page with the list button next to the bookmark.
    </p>
  {:else}
    <div class="grid gap-3 sm:grid-cols-2">
      {#each atproto.lists as list (list.uri ?? list.createdAt ?? list.name)}
        <div class="rounded-md border p-2.5">
          <div class="flex items-center justify-between gap-2">
            {#if editingListUri === list.uri}
              <Input
                bind:value={editName}
                class="w-full"
                onkeydown={(e) => {
                  if (e.key === "Enter") commitRename(list);
                  else if (e.key === "Escape") editingListUri = undefined;
                }}
                onblur={() => commitRename(list)}
              />
            {:else}
              <div class="group flex min-w-0 items-center gap-1">
                <button
                  class="truncate text-sm font-medium hover:underline"
                  title="Rename list"
                  onclick={() => {
                    editingListUri = list.uri;
                    editName = list.name;
                  }}
                >
                  {list.name}
                </button>
                <span
                  class="icon-[lucide--pencil] size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                  aria-hidden="true"
                ></span>
              </div>
            {/if}
            <span class="flex items-center">
              <Button
                size="icon-xs"
                variant="ghost"
                title={atproto.isListPublic(list) ? "Make private" : "Make public"}
                aria-label={atproto.isListPublic(list) ? "Make list private" : "Make list public"}
                onclick={() => toggleVisibility(list)}
              >
                <span
                  class={`size-3.5 ${atproto.isListPublic(list) ? "icon-[lucide--globe]" : "icon-[lucide--lock]"}`}
                  aria-hidden="true"
                ></span>
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                title="Delete list"
                aria-label="Delete list"
                onclick={() => deleteListWithUndo(list)}
              >
                <span class="icon-[lucide--trash-2] size-3.5"></span>
              </Button>
            </span>
          </div>
          {#if list.description}
            <p class="mt-0.5 text-xs text-muted-foreground">{list.description}</p>
          {/if}
          {#if list.items.length > 0}
            <ul class="mt-1.5 flex flex-wrap gap-2 text-sm">
              {#each list.items as item (item.type + "-" + item.id)}
                <li class="inline-flex items-center gap-0.5 rounded border pe-1">
                  <a
                    href={refHref(item.type, item.id)}
                    class="rounded px-2 py-0.5 text-xs hover:bg-muted"
                  >
                    {resolvedRefs[refKey(item)]?.name ?? `${item.type}/${item.id}`}
                  </a>
                  <button
                    type="button"
                    class="rounded p-0.5 text-muted-foreground hover:text-destructive"
                    title="Remove from the list"
                    aria-label="Remove {resolvedRefs[refKey(item)]?.name ?? `${item.type}/${item.id}`} from the list"
                    onclick={() => removeListItemWithUndo(list, item)}
                  >
                    <span class="icon-[lucide--x] size-3"></span>
                  </button>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="mt-1 text-xs text-muted-foreground">
              Empty list. Add climbs with the list button next to the bookmark.
            </p>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</section>
