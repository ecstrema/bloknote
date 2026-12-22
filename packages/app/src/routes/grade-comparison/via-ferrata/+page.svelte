<script lang="ts">
  import { pageTitle } from "#lib/page-title.js";
  import { UI_VIA_FERRATA_SCALES } from "#lib/data/grading-scale-ids.js";
  import GradeComparisonChart from "../GradeComparisonChart.svelte";
</script>

<svelte:head>
  <title>{pageTitle("Bloknote - Via Ferrata Grade Translator")}</title>
</svelte:head>

<GradeComparisonChart scales={UI_VIA_FERRATA_SCALES} />
