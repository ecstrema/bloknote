<script lang="ts">
  // The shell (sidebar with the sections) moved into the root layout (issue #497): the settings
  // layout only keeps the legacy ?tab= redirect, and centers the content with a limited width
  // like before (issue #500)
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import type { Snippet } from "svelte";

  const { children }: { children: Snippet } = $props();

  // Legacy links and in-flight OAuth logins still point to /settings?tab=account: the accounts
  // moved into the settings page itself (issue #613). The tab is only stripped when no OAuth
  // callback is pending in the fragment: navigating would drop the code and state before the
  // client reads them, killing the sign-in (issue #632).
  $effect(() => {
    if (
      ["account", "accounts"].includes(page.url.searchParams.get("tab") ?? "") &&
      !page.url.hash.includes("code=")
    ) {
      void goto(resolve("/settings"), { replace: true });
    }
  });
</script>

<div class="mx-auto w-full max-w-5xl">
  {@render children?.()}
</div>

