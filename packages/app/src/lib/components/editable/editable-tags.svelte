<script lang="ts">
  import * as Table from "#components/ui/table/index.js";
  import EditableTextarea from "./editable-textarea.svelte";
  import { featureToTypeOSM, getTagRule } from "@bloknote/osm-climbing";
  import type { Key, OsmFeature, Tags } from "osm-api";
  import { cn, INLINE_INPUT_CLASS } from "#lib/utils.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { Button } from "#components/ui/button/index.js";
  import { tagLink } from "#lib/data/parse/tag-links.js";

  const {
    feature,
    featureSlug,
  }: {
    feature: OsmFeature;
    featureSlug: string;
  } = $props();

  const appState = getAppState();
  type TagKey = Key;
  type TagEntry = { key: TagKey; message?: string };

  const tags = $derived.by(() => feature.tags || {});

  const { deprecatedTags, knownTags, invalidTags, unknownTags } = $derived.by(() => {
    const deprecatedTags: TagEntry[] = [];
    const knownTags: TagEntry[] = [];
    const unknownTags: TagEntry[] = [];
    const invalidTags: TagEntry[] = [];

    const featureType = featureToTypeOSM(feature);

    for (let k of Object.keys(tags)) {
      const key = k as TagKey;
      const rule = getTagRule(featureType, key);
      if (!rule) {
        unknownTags.push({ key });
      } else if (typeof rule === "object") {
        deprecatedTags.push({ key, message: rule.deprecated });
      } else if (rule(tags[key]!)) {
        knownTags.push({ key });
      } else {
        invalidTags.push({ key });
      }
    }
    return { deprecatedTags, knownTags, invalidTags, unknownTags };
  });

  // The last table row is always an empty draft row: filling it creates the tag (issue #664)
  let newTag = $state({ key: "", value: "" });
  const newKey = $derived(newTag.key.trim());
  const newKeyError = $derived(
    newKey.length > 255 ? "Keys are limited to 255 characters" : newKey in tags ? "This tag already exists" : undefined,
  );

  function addTag() {
    if (!newKey || !newTag.value || newKeyError) return;
    appState.setTag(featureSlug, newKey as TagKey, newTag.value);
    newTag = { key: "", value: "" };
  }

  // Enter already blurs the single-line inputs, so committing on blur covers both Enter and plain clicks away
  function onNewTagBlur() {
    addTag();
  }

  function onNewTagKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      newTag = { key: "", value: "" };
    }
  }
</script>

{#if appState.osmUser.loggedIn || deprecatedTags.length > 0 || knownTags.length > 0 || invalidTags.length > 0 || unknownTags.length > 0}
  <h2 class="text-lg font-semibold">OpenStreetMap Data</h2>

  <Table.Root class="max-w-lg">
    <Table.Header>
      <Table.Row>
        <Table.Head>Tag</Table.Head>
        <Table.Head>Value</Table.Head>
        {#if appState.osmUser.loggedIn}
          <Table.Head></Table.Head>
        {/if}
      </Table.Row>
    </Table.Header>
    <Table.Body class="font-medium">
      {@render showTags(deprecatedTags, "Deprecated tags", "text-amber-700 dark:text-amber-400")}
      {@render showTags(unknownTags, "Unknown tags", "")}
      {@render showTags(invalidTags, "Invalid tags", "text-destructive")}
      {@render showTags(knownTags, "Known tags", "text-muted-foreground")}
      {#if appState.osmUser.loggedIn}
        {@render showNewTag()}
      {/if}
    </Table.Body>
  </Table.Root>

{:else}
  <p class="text-sm text-muted-foreground">No OpenStreetMap tags.</p>
{/if}

{#snippet showTags(specialTags: TagEntry[], title: string, className: string)}
  {#if specialTags.length > 0}
    <Table.Row
      class={cn(
        "font-bold text-center border-b-3 [border-bottom-style:double] border-b-muted-foreground h-12",
        className,
      )}
    >
      <Table.Cell colspan={appState.osmUser.loggedIn ? 3 : 2}>{title}</Table.Cell>
    </Table.Row>
  {/if}
  {#each specialTags as { key, message } (key)}
    {@const link = tagLink(key, tags[key], tags)}
    <Table.Row class={className}>
      <Table.Cell class="whitespace-normal">
        <div>{key}</div>
        {#if message}
          <p class="text-xs font-normal text-muted-foreground">{message}</p>
        {/if}
      </Table.Cell>
      <Table.Cell>
        <!-- A value that is a link (Wikipedia, website, …) opens next to its editor (issue #723) -->
        <div class="flex items-start gap-1">
          <EditableTextarea
            class="min-w-0 flex-1"
            bind:value={() => tags[key], (v) => appState.setTag(featureSlug, key, v)}
          />
          {#if link}
            <Button size="icon-sm" variant="ghost" href={link} target="_blank" rel="noopener noreferrer" title="Open {key}">
              <span class="icon-[lucide--external-link] shrink-0 size-4" aria-hidden="true"></span>
            </Button>
          {/if}
        </div>
      </Table.Cell>
      {#if appState.osmUser.loggedIn}
        <Table.Cell>
          <Button
            size="icon-sm"
            variant="ghost"
            title="Delete tag {key}"
            onclick={() => appState.deleteTag(featureSlug, key)}
          >
            <span class="icon-[lucide--trash-2] shrink-0 size-4"></span>
          </Button>
        </Table.Cell>
      {/if}
    </Table.Row>
  {/each}
{/snippet}

{#snippet showNewTag()}
  <Table.Row>
    <Table.Cell class="align-top">
      <EditableTextarea
        singleLine
        class={INLINE_INPUT_CLASS}
        placeholder="Key"
        maxlength={255}
        bind:value={newTag.key}
        onkeydown={onNewTagKeydown}
        onblur={onNewTagBlur}
      />
      {#if newKeyError}
        <p class="mt-1 text-xs text-destructive">{newKeyError}</p>
      {/if}
    </Table.Cell>
    <Table.Cell class="align-top">
      <EditableTextarea
        singleLine
        class={INLINE_INPUT_CLASS}
        placeholder="Value"
        maxlength={255}
        bind:value={newTag.value}
        onkeydown={onNewTagKeydown}
        onblur={onNewTagBlur}
      />
    </Table.Cell>
    <Table.Cell></Table.Cell>
  </Table.Row>
{/snippet}
