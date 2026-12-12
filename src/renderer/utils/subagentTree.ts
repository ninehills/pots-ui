import type {
  ConversationEntryDetail,
  ConversationEntryFilterKind,
  SubagentTaskNode,
  SubagentTreeFilter,
} from '../types/pots';

export function countSubagentNodes(tree: readonly SubagentTaskNode[]): number {
  let count = 0;
  for (const node of tree) {
    count += 1 + countSubagentNodes(node.children);
  }
  return count;
}

export function flattenSubagentNodes(
  tree: readonly SubagentTaskNode[],
): readonly SubagentTaskNode[] {
  const result: SubagentTaskNode[] = [];
  const walk = (nodes: readonly SubagentTaskNode[]) => {
    for (const node of nodes) {
      result.push(node);
      walk(node.children);
    }
  };
  walk(tree);
  return result;
}

export function filterSubagentTree(
  tree: readonly SubagentTaskNode[],
  filter?: SubagentTreeFilter,
): readonly SubagentTaskNode[] {
  const scope = filter?.scope ?? 'all';
  const keyword = filter?.searchQuery?.trim().toLowerCase() ?? '';

  const matchesSelf = (node: SubagentTaskNode): boolean => {
    const scopeOk =
      scope === 'all' || (scope === 'active' ? node.isActive : !node.isActive);
    if (!scopeOk) return false;
    if (!keyword) return true;
    const haystack = [
      node.childId,
      node.title,
      node.brief,
      node.model,
      node.status,
      node.place ?? '',
      node.routine ?? '',
      node.resultPreview ?? '',
      node.errorText ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(keyword);
  };

  const walk = (nodes: readonly SubagentTaskNode[]): SubagentTaskNode[] => {
    const kept: SubagentTaskNode[] = [];
    for (const node of nodes) {
      const keptChildren = walk(node.children);
      if (matchesSelf(node) || keptChildren.length > 0) {
        kept.push({ ...node, children: keptChildren });
      }
    }
    return kept;
  };

  return walk(tree);
}

export function matchesConversationEntry(
  entry: ConversationEntryDetail,
  filterKind: ConversationEntryFilterKind,
  searchQuery: string,
): boolean {
  if (filterKind !== 'all' && !entry.filterCategories.includes(filterKind)) {
    return false;
  }
  const keyword = searchQuery.trim().toLowerCase();
  if (!keyword) return true;

  const toolHaystack = entry.toolCalls
    .map((call) => `${call.toolName} ${call.callId} ${call.argsJson} ${call.resultText}`)
    .join(' ');
  const haystack = [
    String(entry.id),
    entry.kind,
    entry.summary,
    entry.fullText,
    entry.thinkingText ?? '',
    entry.thinkingSummary ?? '',
    entry.wakeMeta?.reason ?? '',
    entry.wakeMeta?.place ?? '',
    entry.errorText ?? '',
    toolHaystack,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(keyword);
}
