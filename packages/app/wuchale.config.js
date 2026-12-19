// @ts-check
import { adapter as svelte } from "@wuchale/svelte";
import { getFuncNameNested } from "wuchale/adapter-utils";
import { defineConfig } from "wuchale";

export default defineConfig({
  locales: ["en", "de", "fr", "es", "it", "pt"],
  adapters: {
    main: svelte({
      loader: "svelte",
      files: {
        include: ["src/**/*.svelte", "src/**/*.svelte.{js,ts}"],
        ignore: [
          "src/lib/components/ui/**",
          "src/lib/i18n.svelte.ts",
          // Scale ids like "French" or "Huesler" are identifiers, not user-facing text: translating
          // them broke getScale(effective(type)) with an empty string (issue #229).
          "src/lib/data/grading-scales.svelte.ts",
          "src/lib/data/network/**",
          "src/routes/edit-map/**",
          "src/routes/commons-oauth/**",
          // The blog is English-only (not localized): its demos and pages must not add keys to the po files
          "src/routes/blog/**",
        ],
      },
      runtime: {
        // wuchale's getFuncNameNested ignores class methods and getters, so it treats them as top
        // level and wraps their runtime in $derived, which makes the Svelte compiler emit a
        // spurious state_referenced_locally warning for every translated string read in the
        // method. Use a plain runtime there instead: each invocation fetches the current runtime,
        // which is just as reactive (the loader reads the $state runtimes array on every call).
        initReactive: (path, file, { module }) => {
          if (path.some((scope) => scope.type === "method")) return false;
          const inTopLevel = getFuncNameNested(path)[0] == null;
          return file.endsWith(".svelte.js") || module ? inTopLevel : inTopLevel ? true : null;
        },
      },
    }),
  },
});
