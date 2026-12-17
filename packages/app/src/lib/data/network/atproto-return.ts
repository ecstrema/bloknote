export function atprotoReturnPath(href: string, origin: string, ticking = false): string | undefined {
  if (!URL.canParse(href, origin)) return;
  const url = new URL(href, origin);
  if (url.origin !== origin) return;
  if (ticking) url.searchParams.set("ticking", "1");
  return `${url.pathname}${url.search}${url.hash}`;
}
