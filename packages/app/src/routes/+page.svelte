<script lang="ts">
  import { resolve } from "$app/paths";
  import BloknoteLogo from "#components/bloknote-logo.svelte";
  import { Button } from "#components/ui/button/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { i18n, locales, localeNames, setLocale } from "#lib/i18n.svelte.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { pageTitle } from "#lib/page-title.js";
  import { regionId, regionNames } from "#lib/data/region-names.js";
  import { getCountrySlug } from "#lib/helpers/slug.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  const GITHUB = "https://github.com/ecstrema/bloknote";

  const features: {
    icon: string;
    title: string;
    text: string;
    href?: string;
  }[] = [
    {
      icon: "icon-[lucide--zap]",
      title: "Fast everywhere",
      text: "The whole dataset is a static API: pages open instantly, wherever you are.",
    },
    {
      icon: "icon-[lucide--wifi-off]",
      title: "Works offline",
      text: "Download a region once, then browse it without any connection.",
    },
    {
      icon: "icon-[lucide--pencil]",
      title: "Improve it in place",
      text: "Everything comes from OpenStreetMap: fix errors, mistagging and missing routes directly on the page.",
    },
    {
      icon: "icon-[lucide--share-2]",
      title: "Open data, shared",
      text: "The data is linked back to OSM and Wikimedia Commons, so other apps can reuse everything.",
    },
    {
      icon: "icon-[lucide--chart-column]",
      title: "Graphs for insights",
      text: "Grade distributions, sessions and edit history rendered as interactive charts.",
    },
    {
      icon: "icon-[lucide--notebook-pen]",
      title: "Your logs stay yours",
      text: "Log your climbs on your Atmosphere identity: the data moves with you across apps.",
    },
    {
      icon: "icon-[lucide--stethoscope]",
      title: "Diagnostics",
      text: "Detect duplicated routes, wrong parents and other mapping issues, with one-click fixes.",
    },
    {
      icon: "icon-[lucide--image]",
      title: "Images from Commons",
      text: "Topos and photos live on Wikimedia Commons under free licenses, linked from the map and the pages.",
    },
    {
      icon: "icon-[lucide--message-square]",
      title: "Comments and stars",
      text: "Rate routes and leave comments, stored on your own identity.",
    },
    {
      icon: "icon-[lucide--eye-off]",
      title: "No tracking",
      text: "There is no server: nothing to track you with, even if we wanted to.",
    },
    {
      icon: "icon-[lucide--github]",
      title: "Open source",
      text: "The whole project is developed in the open on GitHub.",
      href: GITHUB,
    },
  ];

  /** The country is derived from the slug and translated; the name comes from the static API
   * (`data.places`, see +page.ts) and falls back to the country alone when it is unavailable. */
  const placeLabel = (place: { slug: string; name?: string }) => {
    const id = regionId(getCountrySlug(place.slug));
    const country = id === undefined ? undefined : regionNames(i18n.locale)[id];
    return [place.name, country].filter(Boolean).join(" · ");
  };
</script>

<svelte:head>
  <title>{pageTitle("Bloknote")}</title>
  <meta
    name="description"
    content="Explore climbing routes and areas by region. Open data, offline, no tracking."
  />
</svelte:head>

<div class="min-h-screen bg-background text-foreground">
  <header class="border-b">
    <div
      class="mx-auto flex h-16 max-w-5xl items-center justify-between px-5 sm:px-8"
    >
      <a
        href={resolve("/")}
        class="inline-flex items-center gap-2 font-semibold tracking-tight"
      >
        <BloknoteLogo />
        <span>Bloknote</span>
      </a>
      <nav aria-label="Main navigation" class="flex items-center gap-4">
        <a
          href={resolve("/world/[...slug]", { slug: "" })}
          class="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          All routes
        </a>
        <a
          href={resolve("/docs")}
          class="text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          Docs
        </a>
      </nav>
    </div>
  </header>

  <main class="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
    <section class="mb-12 flex max-w-2xl flex-col items-start gap-4">
      <h1 class="text-3xl font-semibold tracking-tight sm:text-4xl">
        The open climbing directory
      </h1>
      <p class="text-sm text-muted-foreground sm:text-base">
        Every crag, sector and route in the world, mapped collaboratively on
        OpenStreetMap. Explore it, improve it, and keep your logbook on your own
        identity.
      </p>
      <Button size="lg" href={resolve("/world/[...slug]", { slug: "" })}>
        Start exploring
        <span aria-hidden="true" class="icon-[lucide--arrow-right] size-4"
        ></span>
      </Button>
    </section>

    <section aria-label="Features" class="mb-12">
      <h2 class="text-lg font-semibold tracking-tight">What it does for you</h2>
      <ul class="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {#each features as feature (feature.title)}
          <li class="flex flex-col gap-1">
            <span class="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                class={`${feature.icon} size-4 shrink-0 text-primary`}
              ></span>
              {#if feature.href}
                <a
                  href={feature.href}
                  target="_blank"
                  rel="noreferrer"
                  class="underline-offset-2 hover:underline"
                >
                  {feature.title}
                </a>
              {:else}
                {feature.title}
              {/if}
            </span>
            {#if feature.title === "Open data, shared"}
              <p class="text-sm text-muted-foreground">
                The data is linked back to OSM and Wikimedia Commons, so
                <a
                  href="https://openclimbing.org"
                  target="_blank"
                  rel="noreferrer"
                  class="underline underline-offset-2 hover:text-foreground"
                >
                  other
                </a>
                <a
                  href="https://github.com/xyz-relativity/ClimbTheWorld-Android"
                  target="_blank"
                  rel="noreferrer"
                  class="underline underline-offset-2 hover:text-foreground"
                >
                  apps
                </a>
                can reuse everything.
              </p>
            {:else}
              <p class="text-sm text-muted-foreground">{feature.text}</p>
            {/if}
          </li>
        {/each}
      </ul>
      <p class="mt-4 text-xs text-muted-foreground">
        See the
        <a
          class="underline underline-offset-2 hover:text-foreground"
          href="https://github.com/ecstrema/bloknote"
          target="_blank"
          rel="noreferrer"
        >
          source on GitHub
        </a>.
      </p>
    </section>

    <section aria-label="Explore" class="mb-12">
      <h2 class="text-lg font-semibold tracking-tight">Explore further</h2>
      <ul class="mt-4 grid gap-3 sm:grid-cols-3">
        <li>
          <a
            href={resolve("/grade-comparison")}
            class="flex h-full flex-col gap-1 rounded-md border p-4 transition hover:border-foreground/30"
          >
            <span class="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                class="icon-[lucide--ruler] size-4 shrink-0 text-primary"
              ></span>
              Grade comparison
            </span>
            <span class="text-sm text-muted-foreground">
              Convert and compare every grading system in the world.
            </span>
          </a>
        </li>
        <li>
          <a
            href={resolve("/edit-map")}
            class="flex h-full flex-col gap-1 rounded-md border p-4 transition hover:border-foreground/30"
          >
            <span class="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                class="icon-[lucide--map] size-4 shrink-0 text-primary"
              ></span>
              Area separation explorer
            </span>
            <span class="text-sm text-muted-foreground">
              How we split geographical points into their areas.
            </span>
          </a>
        </li>
        <li>
          <a
            href={resolve("/docs")}
            class="flex h-full flex-col gap-1 rounded-md border p-4 transition hover:border-foreground/30"
          >
            <span class="flex items-center gap-2 text-sm font-medium">
              <span
                aria-hidden="true"
                class="icon-[lucide--book-open] size-4 shrink-0 text-primary"
              ></span>
              Docs
            </span>
            <span class="text-sm text-muted-foreground">
              How the app works and how to contribute.
            </span>
          </a>
        </li>
      </ul>
    </section>

    <section aria-label="Well mapped areas">
      <h2 class="text-lg font-semibold tracking-tight">Well mapped areas</h2>
      <ul class="mt-4 grid gap-3 sm:grid-cols-2">
        {#each data.places as place (place.slug)}
          <li>
            <a
              href={resolve("/world/[...slug]", { slug: place.slug })}
              class="flex items-center justify-between rounded-md border p-4 text-sm font-medium transition hover:border-foreground/30"
            >
              {placeLabel(place)}
              <span
                aria-hidden="true"
                class="icon-[lucide--chevron-right] size-4 shrink-0 text-muted-foreground"
              ></span>
            </a>
          </li>
        {/each}
      </ul>
    </section>

    <footer
      class="mt-14 flex flex-wrap items-center justify-between gap-3 border-t pt-6 text-sm text-muted-foreground"
    >
      <div class="flex items-center gap-2">
        <span>Bloknote</span>
        <span aria-hidden="true">·</span>
        <a
          href={GITHUB}
          target="_blank"
          rel="noreferrer"
          class="underline underline-offset-2 hover:text-foreground"
        >
          GitHub
        </a>
      </div>
      <Select
        aria-label="Language"
        bind:value={() => i18n.locale, (locale) => {
          void setLocale(locale);
          void atproto.saveSettings({ locale });
        }}
      >
        {#each locales as locale (locale)}
          <option value={locale}>{localeNames[locale]}</option>
        {/each}
      </Select>
    </footer>
  </main>
</div>
