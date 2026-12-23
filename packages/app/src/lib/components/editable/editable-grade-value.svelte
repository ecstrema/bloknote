<script lang="ts">
  import { getAppState } from "#lib/data/app-state.js";
  import { getRelatedGradeScales, scaleIdToTag, type WithSourceTag } from "@bloknote/osm-climbing";
  import { climbingStylePatch, hasExplicitStyle, STYLE_OPTIONS } from "#lib/helpers/climbing-style.js";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import type { Grade } from "#lib/types.js";
  import HolyGrade from "#components/grade/holy-grade.svelte";
  import { Button } from "#components/ui/button/index.js";
  import * as Popover from "#components/ui/popover/index.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { convertGrade, getGradeFromReference, getScale, type ScaleId } from "@bloknote/holy-grade";
  import type { Key, Tags } from "osm-api";
  import { Input } from "#components/ui/input/index.js";

  const {
    grade,
    feature,
    featureSlug,
    gradedProject = false,
    onpatch,
    suggest = false,
  }: {
    grade: WithSourceTag<Grade> | undefined;
    /** The edited feature; only its tags are read, so a not-yet-integrated node can pass `{}` */
    feature: { tags?: Tags };
    featureSlug: string;
    gradedProject?: boolean;
    onpatch?: (patch: { set?: Partial<Record<Key, string>>; remove?: Key[] }) => void;
    /** Suggestion mode (issue #512): the selection is a grade opinion on the ATProto account,
     * not an OSM edit, so the login gate checks the Atmosphere connection instead */
    suggest?: boolean;
  } = $props();

  const appState = getAppState();

  let open = $state(false);
  let choosingScale = $state(false);
  /** In-picker climbing style selection (issue #576): picking one updates the tags, and the grade
   * list follows, since the related scales are derived from them */
  let choosingStyle = $state(false);
  let draftScaleId = $state<ScaleId>();
  /** Scale whose description is shown under the grading systems list (issue #633) */
  let describedScaleId = $state<ScaleId>();

  const tags = $derived(feature.tags || {});
  const relatedScales = $derived(getRelatedGradeScales(tags, grade?.v.scale));
  const regionDefaults = $derived(getDefaultGradingScales(featureSlug));

  /**
   * Via ferrata grades are always edited on the Hüsler scale so they save as the bare numbers
   * OSM's via_ferrata_scale prescribes — sac_scale never appears in the picker (issue #397).
   * The user's preferred via ferrata scale only drives the display, through HolyGrade.
   */
  const pickerScales = $derived(
    relatedScales.filter((s) => s.gradeType !== "viaFerrata" || s.id === "Huesler"),
  );

  const defaultScaleId = $derived.by((): ScaleId => {
    const first = relatedScales[0];
    // The picker selects the region's own grading system (issue #541): a UK crag is graded on the
    // UK system, and the selection writes that system's OSM tag. Grades of a system the user does
    // not understand are still translated for display to their preferred scale (issue #188, through
    // HolyGrade), so no manual scale switching is needed to read the list.
    if (first?.gradeType === "boulder") return regionDefaults.boulder;
    if (first?.gradeType === "route") return regionDefaults.route;
    if (first?.gradeType === "viaFerrata") return "Huesler";
    return first?.id ?? regionDefaults.route;
  });

  const activeScaleId = $derived(
    grade && grade.v.scale !== "unknown" && grade.v.scale !== "SAC"
      ? grade.v.scale
      : (draftScaleId ?? defaultScaleId),
  );
  const activeScale = $derived(getScale(activeScaleId) ?? relatedScales[0]!);
  const gradeTagKey = $derived(
    grade?.source && grade.v.scale !== "SAC"
      ? grade.source
      : scaleIdToTag(activeScale.id) || "climbing:grade:yds_class",
  );
  const currentGradeValue = $derived(grade ? (tags[gradeTagKey] ?? grade.v.v) : undefined);

  /**
   * UK routes carry two grades at once (issue #477): the adjectival grade describes the overall
   * seriousness, the technical grade the hardest move. Whenever one of them is selected, the
   * picker shows both lists side by side and each selection writes its own tag.
   */
  const siblingScaleId = $derived(
    activeScale.id === "UKTech" ? ("UKAdj" as const) : activeScale.id === "UKAdj" ? ("UKTech" as const) : undefined,
  );
  const siblingScale = $derived(siblingScaleId ? getScale(siblingScaleId) : undefined);
  const siblingTagKey = $derived(siblingScaleId ? (scaleIdToTag(siblingScaleId) as Key | undefined) : undefined);
  const siblingValue = $derived(siblingTagKey ? tags[siblingTagKey] : undefined);

  function selectGrade(value: string) {
    const set: Partial<Record<Key, string>> = { [gradeTagKey]: value };
    // Picking a route grade on a feature without an explicit style marks it as sport (issue #575):
    // route scales are the sport/trad-neutral default, and unstyled routes would otherwise fall
    // back to "sport" implicitly only in some views. Boulders, aid, ice, ... are implied by their
    // own grade tags, so they never need the explicit tag here.
    if (activeScale.gradeType === "route" && !hasExplicitStyle(tags)) set["climbing:sport"] = "yes";
    applyPatch({ set });
  }

  // Filtered grade picking (issue #513): typing shows the grades of every related scale that
  // include the query, labeled with their scale, so no scale switching is needed to enter a
  // grade written in another system. Matching anywhere in the name, not just the prefix
  // (issue #789): "13" finds "5.13a".
  let filter = $state("");
  const filteredGrades = $derived.by(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return undefined;
    const results: { scaleId: ScaleId; name: string }[] = [];
    for (const scale of pickerScales) {
      for (const name of scale.gradeMapping.keys()) {
        if (name.toLowerCase().includes(query)) results.push({ scaleId: scale.id, name });
        if (results.length >= 40) return results;
      }
    }
    return results;
  });

  function selectFilteredGrade(scaleId: ScaleId, name: string) {
    const key = scaleIdToTag(scaleId);
    if (!key) return;
    const set: Partial<Record<Key, string>> = { [key]: name };
    if (getScale(scaleId)?.gradeType === "route" && !hasExplicitStyle(tags)) set["climbing:sport"] = "yes";
    applyPatch({
      set,
      remove: grade?.source && grade.source !== key ? [grade.source] : [],
    });
    filter = "";
  }

  function applyPatch(patch: { set?: Partial<Record<Key, string>>; remove?: Key[] }) {
    if (onpatch) onpatch(patch);
    else appState.applyTagPatch(featureSlug, patch);
  }

  function pickStyle(styleKey: string) {
    choosingStyle = false;
    applyPatch(climbingStylePatch(tags, styleKey));
  }

  function changeGradingScale(targetScaleId: ScaleId) {
    choosingScale = false;
    draftScaleId = targetScaleId;
    if (!grade) return;

    const scaleToConvertTo = getScale(targetScaleId);
    const newGradeKey = scaleIdToTag(targetScaleId);
    if (!scaleToConvertTo || !newGradeKey) return;

    const newGrade =
      grade.v.scale === "unknown"
        ? getGradeFromReference(50, scaleToConvertTo)
        : convertGrade(grade.v.v, grade.v.scale, scaleToConvertTo);
    if (!newGrade) return;

    applyPatch({ set: { [newGradeKey]: newGrade }, remove: [grade.source] });
  }

  function deleteGrade() {
    if (!grade) return;
    applyPatch({
      remove: [
        grade.source,
        ...(grade.source !== "climbing:grade" && tags["climbing:grade"] ? ["climbing:grade" as const] : []),
      ],
    });
    open = false;
  }

  function scrollIfSelected(node: HTMLElement, isSelected: boolean) {
    if (isSelected) requestAnimationFrame(() => node.scrollIntoView({ block: "center" }));
    return {
      update(selected: boolean) {
        if (selected) requestAnimationFrame(() => node.scrollIntoView({ block: "center" }));
      },
    };
  }
</script>

<Popover.Root
  bind:open
  onOpenChange={(isOpen) => {
    if (!isOpen) {
      choosingScale = false;
      choosingStyle = false;
      filter = "";
      return;
    }
    // Not logged in: the change could not be saved, offer the shared login dialog instead
    // of the picker (issue #435). Suggestions go to the ATProto account (issue #512).
    if (suggest) {
      if (!atproto.configured) {
        open = false;
        loginPrompt.open("atproto");
      }
      return;
    }
    if (!appState.osmUser.loggedIn) {
      open = false;
      loginPrompt.open("osm");
    }
  }}
>
  <Popover.Trigger>
    {#snippet child({ props })}
      {#if grade}
        <div class="group/gradewarning relative inline-flex">
          <Button {...props} variant="ghost" class={gradedProject ? "opacity-70 grayscale" : undefined}>
            <HolyGrade class="font-semibold text-sm" grade={grade.v} />
          </Button>
          {#if gradedProject}
            <div
              class="pointer-events-none absolute top-full left-0 z-50 mt-1 hidden w-72 rounded-md border bg-popover p-3 text-popover-foreground shadow-md group-hover/gradewarning:pointer-events-auto group-hover/gradewarning:block"
            >
              <p class="text-sm">
                This route is named as a project but has a grade assigned ({grade.v.v}). Projects are typically
                unclimbed and ungraded.
              </p>
              <Button size="sm" variant="outline" class="mt-2" onclick={deleteGrade}>Remove grade</Button>
            </div>
          {/if}
        </div>
      {:else}
        <Button {...props} class="text-muted-foreground" variant="outline">
          {suggest ? "Add grade opinion" : "Add Grade"}
        </Button>
      {/if}
    {/snippet}
  </Popover.Trigger>

  <Popover.Content class="w-auto p-2">
    <!-- Filter across every related scale (issue #513): matches start with the query, labeled
         with their scale -->
    <Input bind:value={filter} placeholder="Filter grades" class="mb-1 h-7 w-full text-xs" aria-label="Filter grades" />
    <div class="flex items-start gap-2">
      <div class="flex max-h-60 min-w-28 flex-col gap-0.5 overflow-y-auto pr-1" role="listbox" aria-label="Grades">
        {#if siblingScale}
          <p class="px-2 text-[11px] font-medium text-muted-foreground">{activeScale.id}</p>
        {/if}
        {#if filteredGrades}
          {#each filteredGrades as entry (entry.scaleId + entry.name)}
            <Button
              variant="ghost"
              size="sm"
              class="w-full justify-between gap-2 px-2 font-normal"
              role="option"
              onclick={() => selectFilteredGrade(entry.scaleId, entry.name)}
            >
              <HolyGrade grade={{ v: entry.name, scale: entry.scaleId }} convert={true} />
              <span class="text-[11px] text-muted-foreground">{entry.scaleId}</span>
            </Button>
          {:else}
            <p class="px-2 py-1 text-xs text-muted-foreground">No grades</p>
          {/each}
        {:else}
          {#each activeScale.gradeMapping.keys() as name (name)}
            {@const selected = currentGradeValue === name}
            <Button
              variant={selected ? "secondary" : "ghost"}
              size="sm"
              class="w-full justify-between px-2 font-normal"
              role="option"
              aria-selected={selected}
              onclick={() => selectGrade(name)}
            >
              <span use:scrollIfSelected={selected}>
                <HolyGrade grade={{ v: name, scale: activeScale.id }} convert={true} />
              </span>
              {#if selected}
                <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
              {/if}
            </Button>
          {/each}
        {/if}
      </div>

      {#if siblingScale && siblingTagKey}
        <!-- The paired UK grade list (issue #477): clicking the selected value again removes it -->
        <div
          class="flex max-h-60 min-w-24 flex-col gap-0.5 overflow-y-auto border-l pl-1"
          role="listbox"
          aria-label="{siblingScale.id} grades"
        >
          <p class="px-2 text-[11px] font-medium text-muted-foreground">{siblingScale.id}</p>
          {#each siblingScale.gradeMapping.keys() as name (name)}
            {@const selected = siblingValue === name}
            <Button
              variant={selected ? "secondary" : "ghost"}
              size="sm"
              class="w-full justify-between px-2 font-normal"
              role="option"
              aria-selected={selected}
              title={selected ? `Remove the ${siblingScale.id} grade` : `Set the ${siblingScale.id} grade`}
              onclick={() =>
                applyPatch(selected ? { remove: [siblingTagKey] } : { set: { [siblingTagKey]: name } })}
            >
              <span>
                <HolyGrade grade={{ v: name, scale: siblingScale.id }} convert={true} />
              </span>
              {#if selected}
                <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
              {/if}
            </Button>
          {/each}
        </div>
      {/if}

      <div class="flex min-w-36 flex-col gap-1.5 border-l pl-2">
        <Button
          variant="outline"
          size="sm"
          class="w-full justify-between gap-2"
          aria-expanded={choosingScale}
          onclick={() => (choosingScale = !choosingScale)}
        >
          <span>{activeScale.id}</span>
          <span class="icon-[lucide--chevrons-up-down] shrink-0 size-3.5 text-muted-foreground"></span>
        </Button>

        {#if choosingScale}
          <div
            class="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md border p-1"
            role="listbox"
            aria-label="Grading systems"
          >
            {#each pickerScales as s (s.id)}
              <div class="flex w-full items-center gap-0.5">
                <Button
                  variant={s.id === activeScale.id ? "secondary" : "ghost"}
                  size="xs"
                  class="flex-1 justify-start"
                  onclick={() => changeGradingScale(s.id)}
                >
                  {s.id}
                </Button>
                <!-- The (i) next to the scale name, with the system's description (issue #633) -->
                <button
                  type="button"
                  class="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                  aria-label={`About the ${s.id} scale`}
                  aria-expanded={describedScaleId === s.id}
                  onclick={() => (describedScaleId = describedScaleId === s.id ? undefined : s.id)}
                >
                  <span class="icon-[lucide--info] size-3.5"></span>
                </button>
              </div>
            {/each}
          </div>
          {#if describedScaleId}
            <p class="px-1 text-[11px] text-muted-foreground">
              {getScale(describedScaleId)?.description}
            </p>
          {/if}
        {/if}

        {#if choosingStyle}
          <!-- Style selection in place (issue #576): the picked style updates the tags, and the
               grade list closes the loop by showing the style's scales -->
          <div
            class="flex max-h-40 flex-col gap-0.5 overflow-y-auto rounded-md border p-1"
            role="listbox"
            aria-label="Climbing styles"
          >
            {#each STYLE_OPTIONS as [key, label] (key)}
              <Button variant="ghost" size="xs" class="w-full justify-start" onclick={() => pickStyle(key)}>
                {label}
              </Button>
            {/each}
          </div>
        {:else}
          <Button
            variant="ghost"
            size="sm"
            class="w-full justify-start px-2 text-left text-xs text-muted-foreground"
            onclick={() => (choosingStyle = true)}
          >
            Looking for scales for other styles?
          </Button>
        {/if}

        <Button
          variant="outline"
          size="sm"
          class="w-full justify-start gap-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
          disabled={!grade}
          onclick={deleteGrade}
        >
          <span class="icon-[lucide--trash-2] shrink-0 size-3.5"></span>
          <span>{suggest ? "Remove opinion" : "Delete"}</span>
        </Button>
      </div>
    </div>
  </Popover.Content>
</Popover.Root>
