<script lang="ts">
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import { Button } from "#components/ui/button/index.js";
  import TopoOverlay from "#lib/components/topo/topo-overlay.svelte";
  import GradeHistogram from "#lib/components/charts/grade-histogram.svelte";
  import MiniSectorStats from "#components/mini-sector-stats.svelte";
  import { disciplineLabel, disciplineScale } from "#lib/components/charts/discipline-meta.svelte.js";
  import {
    directCommonsImage,
    findMatchingImageTag,
    getImagesFromTags,
    parsePath,
    type CommonsImage,
    type RouteOverlayPath,
  } from "#lib/components/topo/topo-helpers.js";
  import { getCoordinates, getGrade, extractRouteStyle, ROUTE_STYLE_LABELS, computeSectorStats } from "@bloknote/osm-climbing";
  import type { SectorStats as Stats } from "@bloknote/osm-climbing";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getAreaKindLabel } from "#lib/data/parse/diagnostics.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { elementTicked } from "#lib/data/network/atproto.svelte.js";
  import { productionUrl } from "#lib/helpers/url.js";
  import { renderSVG } from "uqr";
  import type { DataJSON } from "@bloknote/common";
  import type { OsmFeature } from "osm-api";
  import { renderMapScreenshot } from "./map-screenshot.js";

  /**
   * Printable guide of an area or sector (issues #198, #598). An area prints an overview page —
   * map screenshot, the same graphs as the overview page, the sector list and a QR code — and
   * then one section per sector: the tiny difficulty bar, the pictures spanning both columns with
   * the routes numbered where they are drawn, and the two-column route list with tick boxes
   * pre-ticked from the logbook. The browser print dialog produces the PDF.
   */

  const slug = $derived(page.url.searchParams.get("slug") ?? "");

  interface PrintSection {
    slug: string;
    name: string;
    feature: OsmFeature;
    routes: { slug: string; feature: OsmFeature }[];
    images: CommonsImage[];
    /** Routes are numbered per section, matching the labels drawn on its pictures */
    numbering: Map<string, number>;
    /** Difficulty distribution of the section's routes, for the tiny graph (issue #598) */
    stats: Stats;
  }

  let feature = $state<OsmFeature>();
  let sections = $state<PrintSection[]>([]);
  let screenshot = $state<string>();
  let ratios = $state<Record<string, number | undefined>>({});
  let loading = $state(true);

  $effect(() => {
    const target = slug;
    let cancelled = false;
    loading = true;
    feature = undefined;
    sections = [];
    screenshot = undefined;
    void (async () => {
      const node = await dataClient.getNode(target);
      if (cancelled) return;
      if (!node || node.type === "geographic") {
        loading = false;
        return;
      }
      feature = node as OsmFeature;
      const collected = await collectSections(target, node as OsmFeature, 0);
      if (cancelled) return;
      sections = collected;
      loading = false;
      // The screenshot renders in the background: the guide prints fine without it waiting
      void renderMapScreenshot(screenshotBounds(node as OsmFeature, collected)).then((png) => {
        if (!cancelled && png) screenshot = png;
      });
    })();
    return () => {
      cancelled = true;
    };
  });

  /** The pictures of the sector itself, completed with the ones referenced by its routes */
  function imagesFor(feature: OsmFeature, routes: { feature: OsmFeature }[]): CommonsImage[] {
    const seen = new Set<string>();
    const list: CommonsImage[] = [];
    for (const image of [
      ...getImagesFromTags(feature.tags),
      ...routes.flatMap((route) => getImagesFromTags(route.feature.tags)),
    ]) {
      if (seen.has(image.normalizedTitle)) continue;
      seen.add(image.normalizedTitle);
      list.push(image);
    }
    return list;
  }

  function sectionFor(slug: string, feature: OsmFeature, routes: { slug: string; feature: OsmFeature }[]): PrintSection {
    return {
      slug,
      name: getLocalizedName(feature) ?? "Unnamed",
      feature,
      routes,
      images: imagesFor(feature, routes),
      numbering: new Map(routes.map((route, index) => [route.slug, index + 1])),
      stats: computeSectorStats(routes.map((route) => route.feature)),
    };
  }

  /**
   * One section per grouping of routes: every child area becomes a section, descending into
   * nested areas, and the routes hanging directly on a place form a section of their own
   * (issue #598). A child area that only groups further children appears through them.
   */
  async function collectSections(parentSlug: string, parentFeature: OsmFeature, depth: number): Promise<PrintSection[]> {
    const children = await dataClient.getChildren(parentSlug);
    const entries = Object.entries(children ?? {}) as [string, DataJSON][];
    const directRoutes = entries
      .filter(([, data]) => featureToType(data) === "route")
      .map(([childSlug, data]) => ({ slug: childSlug, feature: data as OsmFeature }));
    const childAreas = entries.filter(([, data]) => featureToType(data) === "area");

    const sections: PrintSection[] = [];
    for (const [childSlug, data] of childAreas) {
      sections.push(...(await collectSections(childSlug, data as OsmFeature, depth + 1)));
    }
    if (directRoutes.length > 0 || (childAreas.length === 0 && depth > 0)) {
      sections.push(sectionFor(parentSlug, parentFeature, directRoutes));
    }
    return sections;
  }

  /** All the points of a feature: its representative coordinate and its way geometry, if any */
  function pointsOf(feature: OsmFeature): { lat: number; lon: number }[] {
    const points: { lat: number; lon: number }[] = [];
    const coordinates = getCoordinates(feature);
    if (coordinates) points.push(coordinates);
    const geometry = (feature as { geometry?: { lat: number; lon: number }[] }).geometry;
    for (const point of geometry ?? []) points.push({ lat: point.lat, lon: point.lon });
    return points;
  }

  /** Bounds covering the printed place and every route of its sections, for the map screenshot */
  function screenshotBounds(root: OsmFeature, sections: PrintSection[]): [[number, number], [number, number]] {
    const points = [
      root,
      ...sections.flatMap((section) => [section.feature, ...section.routes.map((route) => route.feature)]),
    ].flatMap(pointsOf);
    const lons = points.map((point) => point.lon);
    const lats = points.map((point) => point.lat);
    let west = Math.min(...lons);
    let east = Math.max(...lons);
    let south = Math.min(...lats);
    let north = Math.max(...lats);
    // A single representative point would zoom to the maximum: keep a neighborhood visible
    const minSpan = 0.004;
    if (east - west < minSpan) {
      const center = (east + west) / 2;
      west = center - minSpan / 2;
      east = center + minSpan / 2;
    }
    if (north - south < minSpan) {
      const center = (north + south) / 2;
      south = center - minSpan / 2;
      north = center + minSpan / 2;
    }
    return [
      [west, south],
      [east, north],
    ];
  }

  function overlayPathsFor(image: CommonsImage, section: PrintSection): RouteOverlayPath[] {
    const paths: RouteOverlayPath[] = [];
    for (const route of section.routes) {
      const match = findMatchingImageTag(route.feature.tags, image.title);
      const points = parsePath(route.feature.tags?.[match?.pathKey ?? ""]);
      if (points.length === 0) continue;
      paths.push({
        slug: route.slug,
        // The routes are numbered on the pictures like in the list below (issue #198)
        label: String(section.numbering.get(route.slug) ?? ""),
        points,
        active: false,
      });
    }
    return paths;
  }

  const totalRoutes = $derived(sections.reduce((sum, section) => sum + section.routes.length, 0));

  /** The overview graphs: the same difficulty histograms as the place page (issue #598) */
  const overviewStats = $derived(
    computeSectorStats(sections.flatMap((section) => section.routes.map((route) => route.feature))),
  );

  /** Disciplines of the overview that actually hold graded climbs */
  const overviewDisciplines = $derived(
    overviewStats.disciplines.filter((discipline) =>
      discipline.styles.some((style) => Object.keys(style.grades).length > 0),
    ),
  );

  /** The overview lists the sector sections; a lone self-section (a printed sector) is not listed */
  const overviewSections = $derived(
    sections.length > 1 ? sections : sections.filter((section) => section.slug !== slug),
  );

  const routeMeta = (routeFeature: OsmFeature): string[] => {
    const tags = routeFeature.tags ?? {};
    const meta: string[] = [];
    const grade = getGrade(tags)?.v.v;
    if (grade) meta.push(grade);
    const style = extractRouteStyle(tags);
    if (style) meta.push(ROUTE_STYLE_LABELS[style] ?? style);
    if (tags["climbing:length"]) meta.push(`${tags["climbing:length"]} m`);
    if (tags["climbing:bolts"]) meta.push(`${tags["climbing:bolts"]} bolts`);
    return meta;
  };
</script>

<svelte:head>
  <title>{getLocalizedName(feature) ?? "Print"}</title>
</svelte:head>

{#snippet qr(targetSlug: string)}
  {@const url = productionUrl(resolve("/world/[...slug]", { slug: targetSlug }))}
  <a
    href={url}
    class="block w-14 shrink-0 [&>svg]:h-full [&>svg]:w-full"
    title="Open this place on bloknote"
    aria-label="QR code linking to this place on bloknote"
  >
    {@html renderSVG(url, { ecc: "M" })}
  </a>
{/snippet}

{#snippet tickBox(routeFeature: OsmFeature)}
  {@const ticked = elementTicked({ type: routeFeature.type, id: routeFeature.id })}
  <span
    class="mt-[2px] inline-flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-neutral-400"
    class:bg-neutral-800={ticked}
    aria-label={ticked ? "Climbed" : "Not climbed yet"}
  >
    {#if ticked}
      <span class="icon-[lucide--check] size-3 text-white"></span>
    {/if}
  </span>
{/snippet}

<div class="mx-auto w-full max-w-3xl bg-white p-6 text-black sm:p-10">
  <div class="no-print mb-6 flex items-center justify-between gap-2">
    <Button variant="link" class="h-auto p-0 text-sm text-neutral-500" onclick={() => history.back()}>
      ← Back
    </Button>
    <Button size="sm" onclick={() => window.print()}>
      <span class="icon-[lucide--printer] shrink-0 size-4"></span>
      Print / save as PDF
    </Button>
  </div>

  {#if loading}
    <p class="text-sm text-neutral-500">Loading…</p>
  {:else if !feature}
    <p class="text-sm text-neutral-500">Nothing to print. Open an area or a sector and click Print there.</p>
  {:else}
    <!-- Overview page (issue #598): title, description, map screenshot, the overview graphs, the
         sector list and the QR code of the place -->
    <header class="mb-4 flex items-start justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold">{getLocalizedName(feature) ?? "Unnamed"}</h1>
        <p class="mt-1 text-xs text-neutral-500">
          {getAreaKindLabel(feature)}
          {#if totalRoutes > 0}
            · {totalRoutes} route{totalRoutes === 1 ? "" : "s"}
          {/if}
          · Printed from bloknote.org
        </p>
      </div>
      {@render qr(slug)}
    </header>

    {#if feature.tags?.description}
      <p class="mb-6 whitespace-pre-line text-sm">{feature.tags.description}</p>
    {/if}

    {#if screenshot}
      <figure class="mb-6">
        <img
          src={screenshot}
          alt="Map of {getLocalizedName(feature) ?? "the place"}"
          class="block w-full rounded border border-neutral-200"
        />
        <figcaption class="mt-1 text-[10px] text-neutral-400">© OpenStreetMap contributors</figcaption>
      </figure>
    {/if}

    {#each overviewDisciplines as discipline (discipline.type)}
      <div class="mb-6 break-inside-avoid">
        <h2 class="mb-2 text-xs font-semibold uppercase text-neutral-500">
          Difficulties · {disciplineLabel(discipline.type)}
        </h2>
        <GradeHistogram
          stats={discipline}
          scale={disciplineScale(discipline.type, slug)}
          label={disciplineLabel(discipline.type)}
          onselect={() => {}}
          onempty={() => {}}
          onselectall={() => {}}
          onselectstyle={() => {}}
          onselectungraded={() => {}}
        />
      </div>
    {/each}

    {#if overviewSections.length > 0}
      <section class="mb-6 break-inside-avoid">
        <h2 class="mb-2 text-xs font-semibold uppercase text-neutral-500">Sectors</h2>
        <ul class="grid gap-x-10 gap-y-1 text-sm sm:grid-cols-2">
          {#each overviewSections as section (section.slug)}
            <li class="flex items-baseline justify-between gap-3 border-b border-dotted border-neutral-200 pb-0.5">
              <span class="truncate">{section.name}</span>
              <span class="shrink-0 text-xs tabular-nums text-neutral-500">{section.routes.length}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <!-- One section per sector, each starting on a fresh page (issue #598) -->
    {#each sections as section (section.slug)}
      <section class="break-before-page">
        <div class="mb-4 flex items-start justify-between gap-4">
          <h2 class="text-xl font-semibold">{section.name}</h2>
          {@render qr(section.slug)}
        </div>

        <div class="mb-4">
          <MiniSectorStats slug={section.slug} stats={section.stats} />
        </div>

        {#each section.images as image (image.normalizedTitle)}
          {@const imageData = directCommonsImage(image, {})}
          {@const paths = overlayPathsFor(image, section)}
          {#if imageData && paths.length > 0}
            <!-- The pictures span the two route columns and come before all the routes (issue #598) -->
            <figure class="mb-6 break-inside-avoid">
              <div class="relative inline-block w-full">
                <img
                  src={imageData.src}
                  alt={image.normalizedTitle}
                  class="block w-full"
                  onload={(event) => {
                    const { naturalWidth, naturalHeight } = event.currentTarget as HTMLImageElement;
                    ratios[image.normalizedTitle] = naturalWidth / naturalHeight;
                  }}
                />
                {#if ratios[image.normalizedTitle]}
                  <TopoOverlay ratio={ratios[image.normalizedTitle]!} {paths} pathOpacity={1} />
                {/if}
              </div>
            </figure>
          {/if}
        {/each}

        {#if section.routes.length > 0}
          <ol class="columns-2 gap-x-10">
            {#each section.routes as route (route.slug)}
              {@const name = getLocalizedName(route.feature) ?? "Unnamed"}
              <li class="mb-3 break-inside-avoid">
                <div class="flex items-start gap-2">
                  {@render tickBox(route.feature)}
                  <div class="min-w-0 flex-1">
                    <p class="text-[13px] leading-snug">
                      <span class="font-semibold tabular-nums">{section.numbering.get(route.slug)}.</span>
                      {name}
                      {#each routeMeta(route.feature) as meta (meta)}
                        <span class="text-neutral-500"> {meta}</span>
                      {/each}
                    </p>
                    {#if route.feature.tags?.description}
                      <p class="text-xs text-neutral-600">{route.feature.tags.description}</p>
                    {/if}
                  </div>
                </div>
              </li>
            {/each}
          </ol>
        {/if}
      </section>
    {/each}
  {/if}
</div>

<style>
  @media print {
    /* Only the document prints: the toolbar is hidden and the page margins are tightened */
    .no-print {
      display: none;
    }
    @page {
      margin: 12mm;
    }
  }
</style>
