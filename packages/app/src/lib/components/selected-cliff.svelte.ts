/**
 * Key of the cliff selected on the map (`cliff/n123` point, `cliff/w123` line or `rock/w-4`
 * boulder), and of its selected node, shared between the map and the sidebar actions (issue #473
 * feedback). Selecting a node keeps the cliff selected: clicking outside first unselects the
 * node, then the cliff (issue #536). Deep `$state`, not `$state.raw`: the setters below mutate
 * the properties, and raw state does not track mutations, so nothing derived from the selection
 * (the cliff editing toolbar, the sidebar cliff panel) ever re-rendered (issue #788).
 */
export const cliffSelection = $state({
  key: undefined as string | undefined,
  nodeId: undefined as number | undefined,
});

export function setSelectedCliff(key: string | undefined) {
  cliffSelection.key = key;
  cliffSelection.nodeId = undefined;
}

export function setSelectedCliffNode(nodeId: number | undefined) {
  cliffSelection.nodeId = nodeId;
}
