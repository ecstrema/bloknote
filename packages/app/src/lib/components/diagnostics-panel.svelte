<script lang="ts">
  import type { DataJSON } from "@bloknote/common";
  import { getFeature, type Key, type OsmFeature } from "osm-api";
  import { untrack } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { getItemUrl } from "#components/shell/sidebar/utils.js";
  import { Button } from "#components/ui/button/index.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import ClimbingStyles from "#components/climbing-styles.svelte";
  import EditableGrade from "#components/editable/editable-grade.svelte";
  import { getAppState } from "#lib/data/app-state.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getCoordinates, getGrade, isProjectRoute } from "@bloknote/osm-climbing";
  import {
    collectSubtreeDiagnostics,
    diagnosticFixesForPlace,
    getAreaKindLabel,
    type DiagnosticPatch,
    type DiagnosticSeverity,
    type WayDiagnosticsContext,
  } from "#lib/data/parse/diagnostics.js";
  import { collectWayDiagnosticsContext } from "#lib/data/parse/way-diagnostics.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { getParentSlug, getParentSlugs } from "#lib/helpers/slug.js";
  import { snapshot } from "#lib/helpers/svelte.svelte.js";
  import type { DataTree } from "#lib/types.js";

  let { item, slug }: { item: DataTree; slug: string } = $props();

  const appState = getAppState();

  let dbElements = $state.raw<Record<string, DataJSON>>({});
  let dbTruncated = $state(false);
  let loadingSubtree = $state(false);
  let scanningLoaded = $state(false);
  let severityFilter = $state<"all" | DiagnosticSeverity>("all");
  let categoryFilter = $state("all");
  let fixableOnly = $state(false);
  const fixingSlugs = new SvelteSet<string>();
  let fixError = $state<string>();
  let diagnosticsRevision = $state(0);
  /** Live OSM API way data (issue #392): undefined while gathering, empty maps offline */
  let wayContext = $state.raw<WayDiagnosticsContext | undefined>();

  const isAreaLike = $derived(item.feature.type === "geographic" || featureToType(item.feature) === "area");

  $effect(() => {
    const targetSlug = slug;
    if (!isAreaLike || !localDb.ready) {
      dbElements = {};
      dbTruncated = false;
      return;
    }

    let cancelled = false;
    loadingSubtree = true;
    localDb
      .getSubtreeElements(targetSlug, 2000)
      .then((res) => {
        if (cancelled) return;
        dbElements = res.data;
        dbTruncated = res.truncated;
      })
      .finally(() => {
        if (!cancelled) loadingSubtree = false;
      });
    return () => {
      cancelled = true;
    };
  });

  const allEntries = $derived.by(() => {
    void diagnosticsRevision;
    void wayContext;
    return collectSubtreeDiagnostics(item, slug, dbElements, (entrySlug) =>
      appState.tree.getReactiveNode(entrySlug),
    );
  });

  // Gathers the live route-way data (issue #392) once the subtree elements are known
  $effect(() => {
    void diagnosticsRevision;
    const targetSlug = slug;
    if (!isAreaLike || !localDb.ready) {
      wayContext = undefined;
      return;
    }
    let cancelled = false;
    collectWayDiagnosticsContext(item, targetSlug, dbElements, (entrySlug) =>
      appState.tree.getReactiveNode(entrySlug),
    ).then((context) => {
      if (!cancelled) wayContext = context;
    });
    return () => {
      cancelled = true;
    };
  });

  const categories = $derived.by(() => {
    const titles = new Map<string, string>();
    for (const entry of allEntries) {
      for (const d of entry.diagnostics) titles.set(d.id, d.title);
    }
    return [...titles.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  });

  const filteredEntries = $derived.by(() =>
    allEntries
      .map((entry) => ({
        ...entry,
        diagnostics: entry.diagnostics.filter(
          (d) =>
            (severityFilter === "all" || d.severity === severityFilter) &&
            (categoryFilter === "all" || d.id === categoryFilter) &&
            (!fixableOnly || (d.fixes && d.fixes.length > 0) || d.resolver),
        ),
      }))
      .filter((entry) => entry.diagnostics.length > 0),
  );

  const counts = $derived.by(() => {
    let errors = 0;
    let warnings = 0;
    let fixable = 0;
    for (const entry of allEntries) {
      for (const d of entry.diagnostics) {
        if (d.severity === "error") errors++;
        else warnings++;
        if ((d.fixes && d.fixes.length > 0) || d.resolver) fixable++;
      }
    }
    return { errors, warnings, fixable, total: errors + warnings };
  });

  async function scanUnloadedSubtree() {
    scanningLoaded = true;
    try {
      const queue: { node: DataTree; nodeSlug: string }[] = [{ node: item, nodeSlug: slug }];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current.nodeSlug)) continue;
        visited.add(current.nodeSlug);
        if (current.node.feature.type === "geographic" || featureToType(current.node.feature) === "area") {
          await untrack(() => appState.fetchChildren(current.nodeSlug));
          const updated = untrack(() => appState.tree.getReactiveNode(current.nodeSlug)) ?? current.node;
          for (const [childSlug, child] of Object.entries(updated.children ?? {})) {
            queue.push({ node: child, nodeSlug: childSlug });
          }
        }
      }
    } finally {
      scanningLoaded = false;
    }
  }

  /** Loads the node at `targetSlug` into the reactive tree, from its ancestors or the database scan */
  async function ensureNodeLoaded(targetSlug: string): Promise<boolean> {
    if (appState.tree.getReactiveNode(targetSlug)) return true;
    const ancestors = getParentSlugs(targetSlug);
    let startIdx = 0;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (appState.tree.getReactiveNode(ancestors[i]!)) {
        startIdx = i;
        break;
      }
    }
    for (const parentSlug of ancestors.slice(startIdx)) {
      await appState.fetchChildren(parentSlug);
    }

    if (appState.tree.getReactiveNode(targetSlug)) return true;
    const fallback = dbElements[targetSlug];
    const parentSlug = getParentSlug(targetSlug);
    if (fallback && parentSlug !== undefined && appState.tree.getReactiveNode(parentSlug)) {
      appState.tree.integrateNodeIntoTree({ feature: fallback }, targetSlug, parentSlug);
    }
    return !!appState.tree.getReactiveNode(targetSlug);
  }

  async function applyFix(targetSlug: string, patch: DiagnosticPatch, feature: OsmFeature) {
    fixError = undefined;
    fixingSlugs.add(targetSlug);
    try {
      // Removing grade tags from a node of a route way (issue #392): the node only carries the way
      // geometry and is usually not in the data tree, so it is edited like the way node moves
      // (issue #375), through the pending changes. Combined with the tag patch set on the way.
      if (patch.wayNodeRemove) {
        const { id, keys } = patch.wayNodeRemove;
        const [node] = await getFeature("node", id).catch(() => []);
        if (!node) {
          fixError = `Could not load node ${id} from OSM to apply this fix.`;
          return;
        }
        const final = snapshot(node);
        final.tags ??= {};
        for (const key of keys) delete final.tags[key];
        appState.osmUser.markAsDirty(node, `way-node/n${id}`, final);
      }

      // Splitting a route with grades of different disciplines (issue #477): a new route node is
      // created in the same parent, receiving the moved grade and its style tag, which are
      // removed from the original route.
      if (patch.splitRoute) {
        const { gradeKey, styleKey } = patch.splitRoute;
        if (!(await ensureNodeLoaded(targetSlug))) {
          fixError = `Could not load "${targetSlug}" to apply this fix.`;
          return;
        }
        const splitFeature = appState.tree.getReactiveNode(targetSlug)?.feature;
        if (!splitFeature || splitFeature.type !== "node") {
          fixError = "Only routes mapped as nodes can be split.";
          return;
        }
        const parentSlug = getParentSlug(targetSlug);
        if (!parentSlug || !(await ensureNodeLoaded(parentSlug))) {
          fixError = "Could not load the parent sector to split this route.";
          return;
        }
        const parent = appState.tree.getReactiveNode(parentSlug);
        if (!parent) {
          fixError = "Could not load the parent sector to split this route.";
          return;
        }
        const movedValue = splitFeature.tags?.[gradeKey];
        if (!movedValue) {
          fixError = "The grade to move is gone.";
          return;
        }
        const newSlug = appState.createRoute(
          parent,
          parentSlug,
          { lat: splitFeature.lat, lon: splitFeature.lon },
          getLocalizedName(splitFeature),
        );
        const set: Partial<Record<Key, string>> = { [gradeKey]: movedValue };
        if (styleKey) set[styleKey] = "yes";
        appState.applyTagPatch(newSlug, { set });
        appState.applyTagPatch(targetSlug, { remove: styleKey ? [gradeKey, styleKey] : [gradeKey] });
        return;
      }

      // Creating the routes counted by the summary tags of an area (issue #605): new route nodes
      // at the area position, each tagged with the style of the count
      if (patch.createRoutes) {
        const { count, set } = patch.createRoutes;
        if (!(await ensureNodeLoaded(targetSlug))) {
          fixError = `Could not load "${targetSlug}" to apply this fix.`;
          return;
        }
        const parent = appState.tree.getReactiveNode(targetSlug);
        const parentFeature = parent?.feature;
        if (!parent || !parentFeature) {
          fixError = `Could not load "${targetSlug}" to create the routes in it.`;
          return;
        }
        const coordinates = getCoordinates(parentFeature as OsmFeature);
        for (let i = 0; i < count; i++) {
          const newSlug = appState.createRoute(
            parent,
            targetSlug,
            coordinates ? { lat: coordinates.lat, lon: coordinates.lon } : undefined,
          );
          if (set && Object.keys(set).length > 0) appState.applyTagPatch(newSlug, { set });
        }
        return;
      }

      // Replacing a relation member (issue #392) targets the parent relation, not the element
      if (patch.replaceRelationMemberIn) {
        const { relationSlug, from, to } = patch.replaceRelationMemberIn;
        if (!(await ensureNodeLoaded(relationSlug))) {
          fixError = `Could not load "${relationSlug}" to apply this fix.`;
          return;
        }
        appState.replaceRelationMember(relationSlug, from, to);
        return;
      }

      // Removing the element from sectors (issue #278) targets the parent relations, not the
      // element itself: each relation is loaded, then the member is dropped from its members
      if (patch.removeFromRelations) {
        for (const relationSlug of patch.removeFromRelations) {
          if (!(await ensureNodeLoaded(relationSlug))) {
            fixError = `Could not load "${relationSlug}" to apply this fix.`;
            return;
          }
          appState.removeRelationMember(relationSlug, {
            type: feature.type as "node" | "way" | "relation",
            id: feature.id,
          });
        }
        return;
      }

      // Moving route-level tags from a bottom/top point to its parent route way (issue #665): the
      // way receives the tags, the point loses them
      if (patch.moveToParentWay) {
        const { set, remove } = patch.moveToParentWay;
        const waySlug = getParentSlug(targetSlug);
        if (!waySlug || !(await ensureNodeLoaded(waySlug))) {
          fixError = "Could not load the route way to apply this fix.";
          return;
        }
        if (Object.keys(set).length > 0) appState.applyTagPatch(waySlug, { set });
        appState.applyTagPatch(targetSlug, { remove });
        return;
      }

      if (!(await ensureNodeLoaded(targetSlug))) {
        fixError = `Could not load "${targetSlug}" to apply this fix.`;
        return;
      }

      appState.applyTagPatch(targetSlug, patch);
      const updated = appState.tree.getReactiveNode(targetSlug)?.feature;
      if (updated && updated.type !== "geographic" && dbElements[targetSlug]) {
        dbElements = { ...dbElements, [targetSlug]: updated };
      }
    } catch (error) {
      fixError = error instanceof Error ? error.message : "Could not apply fix.";
    } finally {
      fixingSlugs.delete(targetSlug);
      diagnosticsRevision++;
    }
  }

  function featureHref(entrySlug: string, feature: OsmFeature, tab: "diagnostics" | "osm") {
    return `${getItemUrl(getParentSlug(entrySlug) ?? "", feature)}&tab=${tab}`;
  }
</script>

<div class="flex flex-col gap-4">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="text-sm text-muted-foreground">
      {#if loadingSubtree}
        Scanning area...
      {:else if counts.total === 0}
        No tagging issues detected.
      {:else}
        {counts.total} issue{counts.total === 1 ? "" : "s"} across {allEntries.length}
        feature{allEntries.length === 1 ? "" : "s"}
        ({counts.errors} error{counts.errors === 1 ? "" : "s"}, {counts.warnings}
        warning{counts.warnings === 1 ? "" : "s"}).
        {#if dbTruncated}
          <span>Showing first 2,000 elements.</span>
        {/if}
      {/if}
    </div>

    {#if isAreaLike && !localDb.ready}
      <Button size="xs" variant="outline" disabled={scanningLoaded} onclick={scanUnloadedSubtree}>
        <span class="icon-[lucide--search] shrink-0 size-4"></span>
        {scanningLoaded ? "Scanning sub-areas..." : "Scan all sub-areas"}
      </Button>
    {/if}
  </div>

  {#if allEntries.length > 0}
    <div class="flex flex-wrap items-center gap-2">
      <div class="flex gap-1">
        <Button
          size="xs"
          variant={severityFilter === "all" ? "default" : "outline"}
          onclick={() => (severityFilter = "all")}
        >
          All ({counts.total})
        </Button>
        <Button
          size="xs"
          variant={severityFilter === "error" ? "default" : "outline"}
          onclick={() => (severityFilter = "error")}
        >
          Errors ({counts.errors})
        </Button>
        <Button
          size="xs"
          variant={severityFilter === "warning" ? "default" : "outline"}
          onclick={() => (severityFilter = "warning")}
        >
          Warnings ({counts.warnings})
        </Button>
        <Button size="xs" variant={fixableOnly ? "default" : "outline"} onclick={() => (fixableOnly = !fixableOnly)}>
          With fixes ({counts.fixable})
        </Button>
      </div>

      {#if categories.length > 1}
        <Select aria-label="Filter by issue type" class="w-auto max-w-xs" bind:value={categoryFilter}>
          <option value="all">All issue types</option>
          {#each categories as [id, title] (id)}
            <option value={id}>{title}</option>
          {/each}
        </Select>
      {/if}
    </div>
  {/if}

  {#if !appState.osmUser.loggedIn && counts.total > 0}
    <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>Log in with OpenStreetMap to apply quick fixes and publish a changeset.</span>
      <!-- Opens the shared login popup like the other entry points (issue #429) -->
      <Button size="xs" variant="outline" onclick={() => loginPrompt.open("osm")}>Log in</Button>
    </div>
  {/if}
  {#if fixError}
    <p class="text-xs text-destructive">{fixError}</p>
  {/if}

  {#if counts.total === 0 && !loadingSubtree}
    <div class="flex items-center gap-2 rounded-md border p-4 text-sm text-muted-foreground">
      <span aria-hidden="true" class="icon-[lucide--check-circle-2] shrink-0 size-4 text-emerald-600"></span>
      <span>All scanned tags look good.</span>
    </div>
  {:else}
    <div class="flex flex-col gap-3">
      {#each filteredEntries as entry (entry.slug)}
        {@const featureName = getLocalizedName(entry.feature) || "Unnamed"}
        {@const diagnosticsHref = featureHref(entry.slug, entry.feature, "diagnostics")}
        {@const typeLabel =
          featureToType(entry.feature) === "area"
            ? getAreaKindLabel(entry.feature)
            : (featureToType(entry.feature) ?? entry.feature.type)}
        <div
          class="relative rounded-md border p-3 flex flex-col gap-2 [content-visibility:auto] [contain-intrinsic-size:auto_8rem]"
        >
          <a
            href={diagnosticsHref}
            class="absolute inset-0 z-10 rounded-md"
            aria-label={`Open diagnostics for ${featureName}`}
          ></a>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 text-sm">
              <a href={diagnosticsHref} class="relative z-20 font-medium underline underline-offset-2">
                {featureName}
              </a>
              <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground capitalize"
                >{typeLabel}</span
              >
              <!-- Routes show their grade and style inline, editable right here (issue #641): the
                patches go through the same applyFix path as the one-click fixes -->
              {#if featureToType(entry.feature) === "route"}
                <div class="relative z-20 flex items-center gap-1.5">
                  <EditableGrade
                    feature={entry.feature}
                    featureSlug={entry.slug}
                    grade={getGrade(entry.feature.tags ?? {})}
                    gradedProject={isProjectRoute(entry.feature.tags ?? {})}
                    onpatch={(patch) => applyFix(entry.slug, patch, entry.feature)}
                  />
                  <ClimbingStyles
                    feature={entry.feature}
                    featureSlug={entry.slug}
                    editable
                    onpatch={(patch) => applyFix(entry.slug, patch, entry.feature)}
                  />
                </div>
              {/if}
              {#if entry.slug !== slug}
                <span class="text-xs text-muted-foreground">{entry.slug}</span>
              {/if}
            </div>
            <a
              href={featureHref(entry.slug, entry.feature, "osm")}
              class="relative z-20 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Edit OSM tags
            </a>
          </div>

          <ul class="flex flex-col gap-2">
            <!-- Keyed by position: two diagnostics of an entry can share an id, and two fixes the
              same label (issue #605: duplicate each keys would break the rendering) -->
            {#each entry.diagnostics as diag, diagIndex (diagIndex)}
              {@const fixes = diagnosticFixesForPlace(diag, entry.slug)}
              <li class="rounded border bg-muted/30 p-2.5 text-sm flex flex-col gap-1.5">
                <div class="flex items-center gap-2 font-medium">
                  {#if diag.severity === "error"}
                    <span
                      aria-hidden="true"
                      class="icon-[lucide--circle-alert] shrink-0 size-4 shrink-0 text-destructive"
                    ></span>
                  {:else}
                    <span
                      aria-hidden="true"
                      class="icon-[lucide--triangle-alert] shrink-0 size-4 shrink-0 text-amber-600 dark:text-amber-400"
                    ></span>
                  {/if}
                  <span>{diag.title}</span>
                </div>
                <p class="text-xs text-muted-foreground">{diag.description}</p>
                {#if appState.osmUser.loggedIn && fixes.length > 0}
                  <div class="relative z-20 flex flex-wrap gap-1.5 pt-1">
                    {#each fixes as fix, fixIndex (fixIndex)}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={fixingSlugs.has(entry.slug)}
                        onclick={() => applyFix(entry.slug, fix.patch, entry.feature)}
                      >
                        <span class="icon-[lucide--wrench] shrink-0 size-4"></span>
                        {fix.label}
                      </Button>
                    {/each}
                  </div>
                {/if}
                {#if appState.osmUser.loggedIn && diag.resolver}
                  <div class="relative z-20 pt-1">
                    {#if diag.resolver === "climbing-style"}
                      <ClimbingStyles
                        feature={entry.feature}
                        featureSlug={entry.slug}
                        editable
                        onpatch={(patch) => applyFix(entry.slug, patch, entry.feature)}
                      />
                    {:else if diag.resolver === "grade"}
                      <EditableGrade
                        feature={entry.feature}
                        featureSlug={entry.slug}
                        grade={getGrade(entry.feature.tags ?? {})}
                        onpatch={(patch) => applyFix(entry.slug, patch, entry.feature)}
                      />
                    {:else if diag.resolver === "name"}
                      <Input
                        value={entry.feature.tags?.name ?? ""}
                        placeholder="Name"
                        aria-label="Feature name"
                        // The list can be long: keep password managers from scanning the field on
                        // focus, which froze the input for seconds (issue #449)
                        autocomplete="off"
                        name="osm-name"
                        disabled={fixingSlugs.has(entry.slug)}
                        onchange={(event) => {
                          const name = event.currentTarget.value.trim();
                          if (name) void applyFix(entry.slug, { set: { name } }, entry.feature);
                        }}
                      />
                    {/if}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </div>
  {/if}
</div>
