export const WEATHER_CACHE_MAX_AGE = 24 * 60 * 60 * 1000;
export const WEATHER_CACHE_KEY = "bloknote:weather";

export type Coordinates = { lat: number; lon: number };

interface WeatherForecast {
  timezone: string;
  hourly: {
    time: string[];
    temperature_2m: number[];
    precipitation_probability: number[];
    precipitation: number[];
    weather_code: number[];
    wind_speed_10m: number[];
  };
  daily: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: number[];
    precipitation_sum: number[];
  };
}

interface CachedWeather {
  coordinates: Coordinates;
  fetchedAt: number;
  forecast: WeatherForecast;
}

export interface LoadedWeather extends CachedWeather {
  cached: boolean;
}

function storage(): Storage | undefined {
  return typeof localStorage === "undefined" ? undefined : localStorage;
}

function discardWeatherCache(cache: Storage): void {
  try {
    cache.removeItem(WEATHER_CACHE_KEY);
  } catch (error) {
    console.warn("Could not discard the weather cache:", error);
  }
}

function coordinateKey({ lat, lon }: Coordinates): string {
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}

function readStoredWeather(now = Date.now()): CachedWeather | undefined {
  const cache = storage();
  if (!cache) return;
  let raw: string | null;
  try {
    raw = cache.getItem(WEATHER_CACHE_KEY);
  } catch (error) {
    console.warn("Could not read the weather cache:", error);
    return;
  }
  if (!raw) return;
  try {
    const saved = JSON.parse(raw) as CachedWeather;
    if (
      !Number.isFinite(saved.fetchedAt) ||
      saved.fetchedAt > now ||
      now - saved.fetchedAt >= WEATHER_CACHE_MAX_AGE ||
      !Number.isFinite(saved.coordinates?.lat) ||
      !Number.isFinite(saved.coordinates?.lon) ||
      !isWeatherForecast(saved.forecast)
    ) {
      discardWeatherCache(cache);
      return;
    }
    return saved;
  } catch (error) {
    console.warn("Discarding an invalid weather cache:", error);
    discardWeatherCache(cache);
  }
}

export function pruneWeatherCache(): void {
  readStoredWeather();
}

export function readWeatherCache(
  coordinates: Coordinates,
  now = Date.now(),
): Omit<LoadedWeather, "cached"> | undefined {
  const saved = readStoredWeather(now);
  if (!saved) return;
  if (coordinateKey(saved.coordinates) !== coordinateKey(coordinates)) return;
  return saved;
}

function isWeatherForecast(value: unknown): value is WeatherForecast {
  if (!value || typeof value !== "object") return false;
  const forecast = value as Partial<WeatherForecast>;
  return (
    typeof forecast.timezone === "string" &&
    Array.isArray(forecast.hourly?.time) &&
    Array.isArray(forecast.hourly?.temperature_2m) &&
    Array.isArray(forecast.hourly?.precipitation_probability) &&
    Array.isArray(forecast.hourly?.precipitation) &&
    Array.isArray(forecast.hourly?.weather_code) &&
    Array.isArray(forecast.hourly?.wind_speed_10m) &&
    Array.isArray(forecast.daily?.time) &&
    Array.isArray(forecast.daily?.weather_code) &&
    Array.isArray(forecast.daily?.temperature_2m_max) &&
    Array.isArray(forecast.daily?.temperature_2m_min) &&
    Array.isArray(forecast.daily?.precipitation_probability_max) &&
    Array.isArray(forecast.daily?.precipitation_sum)
  );
}

export function weatherUrl({ lat, lon }: Coordinates): URL {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.search = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: "temperature_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m",
    daily:
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum",
    timezone: "auto",
    forecast_days: "7",
    wind_speed_unit: "kmh",
  }).toString();
  return url;
}

/** The recent failures per coordinate: a failed service is not hammered again right away (issue #703) */
const FAILURE_BACKOFF = 5 * 60 * 1000;
const recentFailures = new Map<string, number>();

/** The in-flight loads per coordinate: concurrent widgets share one request instead of racing (issue #703) */
const inFlight = new Map<string, Promise<LoadedWeather | undefined>>();

export async function loadWeather(coordinates: Coordinates): Promise<LoadedWeather | undefined> {
  const key = coordinateKey(coordinates);
  const cached = readWeatherCache(coordinates);
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  if (offline) return cached ? { ...cached, cached: true } : undefined;
  // A request that just failed (rate limit, outage) is not retried on every page visit: the stale
  // cache answers instead, or nothing
  const failedAt = recentFailures.get(key);
  if (failedAt && Date.now() - failedAt < FAILURE_BACKOFF) {
    return cached ? { ...cached, cached: true } : undefined;
  }
  let promise = inFlight.get(key);
  if (!promise) {
    promise = requestWeather(coordinates).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
  }
  return promise;
}

async function requestWeather(coordinates: Coordinates): Promise<LoadedWeather | undefined> {
  const cached = readWeatherCache(coordinates);
  try {
    const response = await fetch(weatherUrl(coordinates), { cache: "no-store" });
    if (!response.ok) throw new Error(`Weather request failed (${response.status})`);
    const forecast: unknown = await response.json();
    if (!isWeatherForecast(forecast)) throw new Error("Weather service returned an invalid response");
    const loaded = { coordinates, fetchedAt: Date.now(), forecast };
    try {
      storage()?.setItem(WEATHER_CACHE_KEY, JSON.stringify(loaded));
    } catch (error) {
      console.warn("Could not save the weather cache:", error);
    }
    recentFailures.delete(coordinateKey(coordinates));
    return { ...loaded, cached: false };
  } catch (error) {
    recentFailures.set(coordinateKey(coordinates), Date.now());
    if (cached) return { ...cached, cached: true };
    throw error;
  }
}

export function weatherCondition(code: number): { icon: string; label: string } {
  if (code === 0) return { icon: "sun", label: "Clear" };
  if (code < 3) return { icon: "cloud-sun", label: "Partly cloudy" };
  if (code < 50) {
    return code >= 45 ? { icon: "cloud-fog", label: "Fog" } : { icon: "cloud", label: "Cloudy" };
  }
  if (code < 60) return { icon: "cloud-drizzle", label: "Drizzle" };
  if (code < 70) return { icon: "cloud-rain", label: "Rain" };
  if (code < 80) return { icon: "cloud-snow", label: "Snow" };
  if (code < 90) return { icon: "cloud-rain", label: "Rain showers" };
  return { icon: "cloud-lightning", label: "Thunderstorm" };
}
