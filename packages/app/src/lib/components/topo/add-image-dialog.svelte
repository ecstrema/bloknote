<script lang="ts">
  import { online } from "svelte/reactivity/window";
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import ErrorDialog from "#components/error-dialog.svelte";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { Textarea } from "#components/ui/textarea/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import {
    explainCommonsError,
    getCommonsAccessToken,
    getCommonsUsername,
    logoutCommons,
    startCommonsLogin,
    uploadCommonsFile,
    CommonsApiError,
  } from "#lib/data/network/commons.js";
  import { onMount } from "svelte";
  import { commonsTitleFromUrl, directCommonsImage, type CommonsImage } from "./topo-helpers.js";

  let {
    open = $bindable(false),
    reusableImages = [],
    categoryFiles = {},
    ownImages = [],
    onadd,
  }: {
    open: boolean;
    reusableImages?: CommonsImage[];
    /** The files of the Commons categories, for their previews (issue #722) */
    categoryFiles?: Record<string, string[] | undefined>;
    ownImages?: CommonsImage[];
    onadd: (title: string) => void;
  } = $props();

  const appState = getAppState();

  let commonsLoggedIn = $state(false);
  let commonsUsername = $state("");
  let uploadFile = $state<File>();
  let uploadPreview = $state("");
  let uploadFilename = $state("");
  let uploadDescription = $state("");
  let uploadSource = $state("");
  let uploadAuthor = $state("");
  // A permissive default avoids blocking uploads; CC BY-SA 4.0 is the most common license on
  // Wikimedia Commons (issue #271)
  let uploadLicense = $state("cc-by-sa-4.0");
  let uploadRightsConfirmed = $state(false);
  let uploading = $state(false);
  let uploadStatus = $state("");
  /** Failures are shown in the error dialog, with a plain-language explanation (issue #271) */
  let errorOpen = $state(false);
  let errorDialog = $state<{ title: string; description: string; details?: string }>();

  // Linking an existing Commons image by URL needs no Wikimedia account (issue #460)
  let urlInput = $state("");
  let urlError = $state("");
  const urlTitle = $derived(commonsTitleFromUrl(urlInput));
  const urlAlreadyAttached = $derived(
    urlTitle !== undefined && ownImages.some((img) => img.normalizedTitle.toLowerCase() === urlTitle.toLowerCase()),
  );
  function submitUrl(event: SubmitEvent) {
    event.preventDefault();
    const title = commonsTitleFromUrl(urlInput);
    if (!title) {
      urlError =
        "Paste a Commons file page or image URL, like https://commons.wikimedia.org/wiki/File:Crag.jpg.";
      return;
    }
    if (ownImages.some((img) => img.normalizedTitle.toLowerCase() === title.toLowerCase())) {
      urlError = "This image is already attached to this feature.";
      return;
    }
    urlInput = "";
    urlError = "";
    onadd(title);
    open = false;
  }

  function showError(error: unknown) {
    errorDialog = explainCommonsError(error);
    errorOpen = true;
  }

  onMount(() => {
    const accessToken = getCommonsAccessToken();
    commonsLoggedIn = Boolean(accessToken);
    if (accessToken && navigator.onLine) {
      void getCommonsUsername(accessToken)
        .then((username) => (commonsUsername = username ?? "Account"))
        .catch((error: unknown) => {
          // A network failure must not log the user out: only an explicit session rejection does
          if (error instanceof CommonsApiError && error.code === "session") {
            logoutCommons();
            commonsLoggedIn = false;
          }
        });
    }
  });

  async function loginUpload() {
    uploadStatus = "";
    // The OAuth round trip goes through Wikimedia domains: pointless (and confusing) offline
    if (!online.current) {
      showError(new Error("offline"));
      return;
    }
    try {
      await startCommonsLogin();
    } catch (error) {
      showError(error);
    }
  }

  function selectUploadFile(event: Event) {
    uploadFile = (event.currentTarget as HTMLInputElement).files?.[0];
    uploadFilename = uploadFile?.name ?? "";
    uploadStatus = "";
    if (uploadPreview) URL.revokeObjectURL(uploadPreview);
    uploadPreview = uploadFile ? URL.createObjectURL(uploadFile) : "";
  }

  async function submitUpload(event: SubmitEvent) {
    event.preventDefault();
    void performUpload();
  }

  async function performUpload() {
    const accessToken = getCommonsAccessToken();
    if (!accessToken || !uploadFile || !uploadFilename.trim() || !uploadDescription.trim()) return;
    // Uploading needs a connection: explain it instead of letting the request fail (issue #271)
    if (!online.current) {
      showError(new Error("offline"));
      return;
    }
    uploading = true;
    uploadStatus = "Uploading image…";
    try {
      const title = await uploadCommonsFile(accessToken, uploadFile, {
        filename: uploadFilename.trim(),
        description: uploadDescription.trim(),
        // Source and author are optional: they default to own work and the Wikimedia username
        // (issue #271)
        source: uploadSource.trim(),
        author: uploadAuthor.trim() || commonsUsername,
        license: uploadLicense,
      });
      uploadStatus = "";
      uploadFile = undefined;
      if (uploadPreview) URL.revokeObjectURL(uploadPreview);
      uploadPreview = "";
      uploadFilename = "";
      uploadDescription = "";
      uploadSource = "";
      uploadAuthor = "";
      uploadRightsConfirmed = false;
      onadd(title);
      open = false;
    } catch (error) {
      showError(error);
    } finally {
      uploading = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
    <Dialog.Header>
      <Dialog.Title>Add image</Dialog.Title>
    </Dialog.Header>

    <div class="flex items-start gap-2 rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground">
      <span aria-hidden="true" class="icon-[lucide--info] shrink-0 mt-0.5 size-3.5 shrink-0"></span>
      <span>
        Images are hosted on Wikimedia Commons under a free license and linked to this climbing feature on
        OpenStreetMap.
      </span>
    </div>

    {#if !appState.osmUser.loggedIn}
      <div class="flex flex-col gap-2">
        <p class="text-sm text-muted-foreground">Log in to attach images to this feature.</p>
        <!-- Opens the shared login popup with the signup link (issues #432 and #433) -->
        <Button size="sm" onclick={() => loginPrompt.open("osm")}>Log in with OpenStreetMap</Button>
      </div>
    {:else}
      {#if reusableImages.length > 0}
        <div class="flex flex-col gap-2">
          <p class="text-xs font-medium text-muted-foreground">Use an existing image from this area</p>
          <!-- min-w-0: a grid child may not shrink below its content, the row would widen the dialog
               instead of scrolling (issue #746) -->
          <div class="flex min-w-0 gap-2 overflow-x-auto pb-1">
            {#each reusableImages as img (img.normalizedTitle)}
              {@const resolved = directCommonsImage(img, categoryFiles)}
              {#if resolved}
                <button
                  type="button"
                  class="relative h-20 w-24 shrink-0 overflow-hidden rounded-md border bg-muted hover:ring-2 hover:ring-ring"
                  onclick={() => {
                    onadd(img.title);
                    open = false;
                  }}
                >
                  <img src={resolved.src} alt="" class="h-full w-full object-cover" />
                </button>
              {/if}
            {/each}
          </div>
        </div>
      {/if}

      <!-- Linking an existing Commons image by URL needs no Wikimedia account (issue #460) -->
      <div class="flex flex-col gap-2 border-t pt-3">
        <p class="text-xs font-medium text-muted-foreground">Add an existing image from Wikimedia Commons</p>
        <form class="flex gap-2" onsubmit={submitUrl}>
          <Input
            bind:value={urlInput}
            placeholder="https://commons.wikimedia.org/wiki/File:..."
            autocomplete="off"
            name="commons-image-url"
            class="grow"
          />
          <Button size="sm" variant="outline" type="submit" disabled={urlInput.trim() !== "" && urlAlreadyAttached}>
            Add
          </Button>
        </form>
        {#if urlError}
          <p class="text-xs text-destructive">{urlError}</p>
        {:else if urlAlreadyAttached}
          <p class="text-xs text-muted-foreground">This image is already attached to this feature.</p>
        {/if}
      </div>

      {#if !commonsLoggedIn}
        <div class="flex flex-col gap-2 border-t pt-3">
          <Button size="sm" variant="outline" onclick={loginUpload} disabled={!online.current}>
            <span class="icon-[lucide--log-in] shrink-0 size-4"></span>
            {online.current ? "Sign in to upload an image" : "Sign in (needs a connection)"}
          </Button>
          <!-- Signup link below the login (issue #433) -->
          <p class="text-xs text-muted-foreground">
            No account yet?
            <a
              class="underline underline-offset-2 hover:text-foreground"
              href="https://commons.wikimedia.org/wiki/Special:CreateAccount"
              target="_blank"
              rel="noreferrer">Create one on Wikimedia Commons</a
            >.
          </p>
        </div>
      {:else}
        <div class="flex flex-col gap-3 border-t pt-3">
          <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Signed in as {commonsUsername || "uploader"}</span>
            <Button
              size="xs"
              variant="ghost"
              onclick={() => {
                logoutCommons();
                commonsLoggedIn = false;
                commonsUsername = "";
              }}
            >
              Log out
            </Button>
          </div>

          <form class="grid gap-3 sm:grid-cols-2" onsubmit={submitUpload}>
            <label class="grid gap-1 text-sm sm:col-span-2">
              Image file
              <Input type="file" accept="image/*" required onchange={selectUploadFile} />
            </label>
            {#if uploadPreview}
              <img
                src={uploadPreview}
                alt=""
                class="max-h-48 w-fit rounded-md border object-contain sm:col-span-2"
              />
            {/if}
            <label class="grid gap-1 text-sm sm:col-span-2">
              Filename
              <Input bind:value={uploadFilename} required />
            </label>
            <label class="grid gap-1 text-sm sm:col-span-2">
              Description
              <Textarea bind:value={uploadDescription} required />
            </label>
            <label class="grid gap-1 text-sm">
              Source
              <Input bind:value={uploadSource} placeholder="Own work" />
            </label>
            <label class="grid gap-1 text-sm">
              Author
              <Input bind:value={uploadAuthor} placeholder={commonsUsername || "Your username"} />
            </label>
            <label class="grid gap-1 text-sm sm:col-span-2">
              <!-- The text in a span keeps wuchale from wrapping the label and the select options
                   into a nested translation context with an undefined variable (issue #267) -->
              <span>License</span>
              <Select bind:value={uploadLicense} required>
                <option value="cc-by-sa-4.0">CC BY-SA 4.0</option>
                <option value="cc-by-4.0">CC BY 4.0</option>
                <option value="cc-zero">CC0</option>
              </Select>
            </label>
            <p class="text-xs text-muted-foreground sm:col-span-2">
              {#if uploadLicense === "cc-by-4.0"}
                Anyone may reuse and adapt the image, including commercially, as long as they credit
                you. Derivatives may be licensed differently.
              {:else if uploadLicense === "cc-zero"}
                You waive all rights: the image enters the public domain. No attribution is required,
                and this cannot be revoked.
              {:else}
                Anyone may reuse and adapt the image, including commercially, as long as they credit
                you and share the result under the same license. This is the most common license on
                Wikimedia Commons.
              {/if}
            </p>
            <label class="flex items-start gap-2 text-xs text-muted-foreground sm:col-span-2">
              <input class="mt-0.5 size-4 shrink-0" type="checkbox" bind:checked={uploadRightsConfirmed} required />
              I have the rights to publish this image under the selected free license.
            </label>
            <div class="sm:col-span-2">
              <Button size="sm" type="submit" disabled={uploading || !online.current || !uploadFile || !uploadRightsConfirmed}>
                <span class="icon-[lucide--upload] shrink-0 size-4"></span>
                {uploading ? "Uploading…" : "Upload image"}
              </Button>
              {#if !online.current}
                <p class="mt-1 text-xs text-muted-foreground">
                  You are offline: uploading to Wikimedia Commons needs a connection.
                </p>
              {/if}
            </div>
          </form>
        </div>
      {/if}

      {#if uploadStatus}
        <p class="text-sm text-muted-foreground" role="status">{uploadStatus}</p>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>

<ErrorDialog
  bind:open={errorOpen}
  title={errorDialog?.title}
  description={errorDialog?.description}
  details={errorDialog?.details}
  onretry={performUpload}
/>
