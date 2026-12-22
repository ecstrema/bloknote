<script lang="ts">
  import { allAlpinismScales } from "@bloknote/holy-grade";
  import GradeComparisonChart from "../GradeComparisonChart.svelte";
  import { pageTitle } from "#lib/page-title.js";
</script>

<svelte:head>
  <title>{pageTitle("Bloknote - Alpinism Grade Translator")}</title>
</svelte:head>

<GradeComparisonChart scales={allAlpinismScales} />