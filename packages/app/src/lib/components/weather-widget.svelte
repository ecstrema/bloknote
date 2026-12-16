<script lang="ts">
  import { building } from "$app/env";
  import Loader from "./ui/loader.svelte";
  import { settings } from "#lib/data/settings.svelte.js";
  import {
    loadWeather,
    weatherCondition,
    type Coordinates,
    type LoadedWeather,
  } from "#lib/data/network/weather.js";

  /** Temperatures and wind speeds in the user's units (issue #609): the API returns metric values */
  const temperature = (celsius: number) => Math.round(settings.imperial ? celsius * 1.8 + 32 : celsius);
  const speed = (kmh: number) => Math.round(settings.imperial ? kmh / 1.609344 : kmh);

  let {
    coordinates,
    compact = false,
    expanded = $bindable(false),
  }: {
    coordinates: Coordinates;
    compact?: boolean;
    expanded?: boolean;
  } = $props();
  let weather = $state.raw<LoadedWeather>();
  let loading = $state(false);
  let error = $state<string>();
  let expandedDay = $state<string>();

  $effect(() => {
    const target = { lat: coordinates.lat, lon: coordinates.lon };
    if (building) return;
    let cancelled = false;
    loading = true;
    error = undefined;
    weather = undefined;
    loadWeather(target)
      .then((result) => {
        if (cancelled) return;
        weather = result;
        expandedDay = result?.forecast.daily.time[1];
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        error = cause instanceof Error ? cause.message : "Could not load the weather";
        if (typeof navigator !== "undefined" && navigator.onLine === false) error = undefined;
      })
      .finally(() => {
        if (!cancelled) loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  const days = $derived(
    weather?.forecast.daily.time.slice(1).map((date, offset) => {
      const i = offset + 1;
      return {
        date,
        code: weather!.forecast.daily.weather_code[i]!,
        min: weather!.forecast.daily.temperature_2m_min[i]!,
        max: weather!.forecast.daily.temperature_2m_max[i]!,
        probability: weather!.forecast.daily.precipitation_probability_max[i],
      };
    }) ?? [],
  );

  function dateLabel(date: string): string {
    return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }

  function fetchedLabel(fetchedAt: number): string {
    return `Fetched ${new Date(fetchedAt).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })}`;
  }

  function hours(date: string) {
    const hourly = weather!.forecast.hourly;
    return hourly.time.flatMap((time, i) => {
      if (!time.startsWith(date) || Number(time.slice(11, 13)) % 2 !== 0) return [];
      return [
        {
          time: time.slice(11, 16),
          code: hourly.weather_code[i]!,
          temperature: hourly.temperature_2m[i]!,
          probability: hourly.precipitation_probability[i],
          wind: hourly.wind_speed_10m[i]!,
        },
      ];
    });
  }
</script>

{#snippet weatherIcon(icon: string, label: string)}
  {#if icon === "sun"}
    <span class="icon-[lucide--sun] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-sun"}
    <span class="icon-[lucide--cloud-sun] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-fog"}
    <span class="icon-[lucide--cloud-fog] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-drizzle"}
    <span class="icon-[lucide--cloud-drizzle] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-rain"}
    <span class="icon-[lucide--cloud-rain] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-snow"}
    <span class="icon-[lucide--cloud-snow] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else if icon === "cloud-lightning"}
    <span class="icon-[lucide--cloud-lightning] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {:else}
    <span class="icon-[lucide--cloud] size-4 text-muted-foreground" title={label} aria-label={label}></span>
  {/if}
{/snippet}

{#if loading && !weather}
  <section class="rounded-md border p-3.5" aria-label="Weather forecast">
    <Loader class="h-24" />
  </section>
{:else if error}
  <p class="rounded-md border border-destructive/40 p-3 text-sm text-destructive" role="alert">
    Weather unavailable: {error}
  </p>
{:else if weather && compact && !expanded}
  {@const preview = days.slice(0, 4)}
  <button
    type="button"
    class="flex w-full items-center gap-3 overflow-x-auto rounded-md bg-muted/40 px-3 py-2 text-left text-xs"
    aria-label="Show detailed weather forecast"
    onclick={() => (expanded = true)}
  >
    <span class="font-medium text-muted-foreground">Weather</span>
    {#each preview as day (day.date)}
      {@const condition = weatherCondition(day.code)}
      <span class="flex shrink-0 items-center gap-1.5">
        {@render weatherIcon(condition.icon, condition.label)}
        <span>{dateLabel(day.date).split(",")[0]}</span>
        <span class="font-medium">{temperature(day.max)}°</span>
      </span>
    {/each}
    <span class="icon-[lucide--chevron-down] ms-auto size-3.5 shrink-0" aria-hidden="true"></span>
  </button>
{:else if weather}
  {@const pastUrl = `https://open-meteo.com/en/docs/historical-weather-api?latitude=${coordinates.lat}&longitude=${coordinates.lon}&timezone=auto`}
  <section class="flex flex-col gap-2 rounded-md border p-3.5" aria-label="Weather forecast">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="text-sm font-semibold">Weather</h2>
      <span class="text-xs text-muted-foreground">{settings.imperial ? "°F" : "°C"}</span>
      {#if weather.cached}
        <span class="text-xs text-muted-foreground">{fetchedLabel(weather.fetchedAt)}</span>
      {/if}
      {#if compact}
        <button
          type="button"
          class="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground"
          onclick={() => (expanded = false)}
        >
          Compact
          <span class="icon-[lucide--chevron-up] size-3.5" aria-hidden="true"></span>
        </button>
      {/if}
      <a
        class={compact
          ? "inline-flex items-center gap-1 text-xs underline underline-offset-2"
          : "ms-auto inline-flex items-center gap-1 text-xs underline underline-offset-2"}
        href={pastUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        Past weather
        <span class="icon-[lucide--external-link] size-3" aria-hidden="true"></span>
      </a>
    </div>
    <div class="flex flex-col divide-y">
      {#each days as day (day.date)}
        {@const condition = weatherCondition(day.code)}
        <div>
          <button
            type="button"
            class="grid w-full grid-cols-[1fr_auto_auto] items-center gap-3 py-2 text-left text-sm"
            aria-expanded={expandedDay === day.date}
            onclick={() => (expandedDay = expandedDay === day.date ? undefined : day.date)}
          >
            <span class="font-medium">{dateLabel(day.date)}</span>
            <span class="flex items-center gap-1.5" title={condition.label}>
              {@render weatherIcon(condition.icon, condition.label)}
              <span>{temperature(day.max)}° <span class="text-muted-foreground">{temperature(day.min)}°</span></span>
            </span>
            <span class="flex items-center gap-1 text-xs text-muted-foreground">
              <span class="icon-[lucide--droplets] size-3.5" aria-hidden="true"></span>
              {day.probability ?? 0}%
              {#if expandedDay === day.date}
                <span class="icon-[lucide--chevron-up] size-3.5" aria-hidden="true"></span>
              {:else}
                <span class="icon-[lucide--chevron-down] size-3.5" aria-hidden="true"></span>
              {/if}
            </span>
          </button>
          {#if expandedDay === day.date}
            <div class="flex gap-2 overflow-x-auto pb-3 pt-1">
              {#each hours(day.date) as hour (hour.time)}
                {@const hourlyCondition = weatherCondition(hour.code)}
                <div class="flex min-w-14 flex-col items-center gap-1 text-xs">
                  <span class="text-muted-foreground">{hour.time}</span>
                  {@render weatherIcon(hourlyCondition.icon, hourlyCondition.label)}
                  <span class="font-medium">{temperature(hour.temperature)}°</span>
                  <span class="text-[11px] text-muted-foreground">{hour.probability ?? 0}% · {speed(hour.wind)} {settings.imperial ? "mph" : "km/h"}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
    <p class="text-[11px] text-muted-foreground">
      Forecasts by
      <a class="underline underline-offset-2" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
        Open-Meteo
      </a>
    </p>
  </section>
{/if}
