import { SvelteSet } from "svelte/reactivity";

/**
 * Mock data shared by the blog demos: the same row height and indent step as the real sidebar
 * (src/lib/components/shell/sidebar/tree-rows.svelte.ts), so the demos behave identically.
 */
export const ROW_HEIGHT = 26;
export const INDENT_STEP_PX = 15;

export interface DemoNode {
  name: string;
  /** Routes are leaves: no fold chevron */
  route?: boolean;
  children?: DemoNode[];
}

export interface DemoRow {
  id: string;
  name: string;
  depth: number;
  route: boolean;
  /** Id of the parent row, to rebuild the floating path of the shallowest visible row */
  parentId: string | null;
}

export function isBranch(node: DemoNode): boolean {
  return !node.route && !!node.children?.length;
}

/** Flattens the visible tree into rows in display order, like collectSidebarTreeRows in the real sidebar */
export function flattenDemoTree(nodes: DemoNode[], open: SvelteSet<string>): DemoRow[] {
  const rows: DemoRow[] = [];
  walk(nodes, null, "", 0);
  return rows;

  function walk(children: DemoNode[], parentId: string | null, path: string, depth: number) {
    for (const node of children) {
      const id = path ? `${path}/${node.name}` : node.name;
      rows.push({ id, name: node.name, depth, route: !!node.route, parentId });
      if (isBranch(node) && open.has(id)) walk(node.children!, id, id, depth + 1);
    }
  }
}

/** The ids of every foldable node, so the demos start fully expanded */
export function allBranchIds(nodes: DemoNode[], path = ""): string[] {
  const ids: string[] = [];
  for (const node of nodes) {
    const id = path ? `${path}/${node.name}` : node.name;
    if (isBranch(node)) ids.push(id, ...allBranchIds(node.children!, id));
  }
  return ids;
}

export const DEMO_TREE: DemoNode[] = [
  {
    name: "Europe",
    children: [
      {
        name: "France",
        children: [
          {
            name: "Occitanie",
            children: [
              {
                name: "Cévennes",
                children: [
                  {
                    name: "Corniche des Cévennes",
                    children: [
                      {
                        name: "Secteur des Genêts",
                        children: [
                          { name: "La Pipe", route: true },
                          { name: "Délire de Grandeur", route: true },
                          { name: "Le Mur des Considérations", route: true },
                        ],
                      },
                      {
                        name: "Secteur des Lauzes",
                        children: [
                          { name: "Au Nom de la Loi", route: true },
                          { name: "Traversée naine", route: true },
                        ],
                      },
                    ],
                  },
                  {
                    name: "Serpentin",
                    children: [
                      { name: "Le Pilier central", route: true },
                      { name: "COCorico", route: true },
                    ],
                  },
                ],
              },
              {
                name: "Calanques",
                children: [
                  {
                    name: "La Candelle",
                    children: [
                      {
                        name: "Secteur des Grottes",
                        children: [
                          { name: "Les Gourmets", route: true },
                          { name: "Pilier rouge", route: true },
                        ],
                      },
                    ],
                  },
                  {
                    name: "L'Ensemble",
                    children: [
                      { name: "Les Doigts de l'Homme", route: true },
                      { name: "La Marie-Rose", route: true },
                    ],
                  },
                ],
              },
            ],
          },
          {
            name: "Alpes",
            children: [
              {
                name: "Chamonix",
                children: [
                  {
                    name: "Les Gaillands",
                    children: [
                      { name: "Le Surplomb", route: true },
                      { name: "Petit toit", route: true },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        name: "Spain",
        children: [
          {
            name: "El Chorro",
            children: [
              {
                name: "La Hoya",
                children: [
                  {
                    name: "Sector España",
                    children: [{ name: "Pan de Ajo", route: true }],
                  },
                ],
              },
              {
                name: "Frontales",
                children: [{ name: "El Filo", route: true }],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "North America",
    children: [
      {
        name: "United States",
        children: [
          {
            name: "Yosemite Valley",
            children: [
              {
                name: "El Capitan",
                children: [
                  { name: "The Nose", route: true },
                  { name: "Freerider", route: true },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

/** The deepest path of the demo tree, used by the depth slider demo */
export const SPINE: { name: string; depth: number; route: boolean }[] = (() => {
  const spine: { name: string; depth: number; route: boolean }[] = [];
  let level = DEMO_TREE;
  let depth = 0;
  while (level.length) {
    const node = level[0]!;
    spine.push({ name: node.name, depth, route: !!node.route });
    if (!node.children?.length) break;
    level = node.children;
    depth++;
  }
  return spine;
})();
