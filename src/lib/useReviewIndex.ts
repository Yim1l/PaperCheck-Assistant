import { computed, type Ref } from "vue";
import type { Finding, Snapshot } from "./revisions";
export function useReviewIndex(
  issues: Ref<Finding[]>,
  rounds: Ref<Snapshot[]>,
) {
  const byParagraph = computed(() => {
    const index = new Map<number, Set<number>>();
    issues.value.forEach((issue, k) => {
      for (const n of [issue.paragraph, ...issue.evidence]) {
        if (!index.has(n)) index.set(n, new Set());
        index.get(n)!.add(k);
      }
    });
    return index;
  });

  const changes = computed(() => {
    const [current, old] = rounds.value;
    if (!old || current.goal !== old.goal) return [];
    return (current.checks ?? []).flatMap((check) => {
      const previous = old.checks?.find(
        (c) => c.item === check.item && c.label === check.label,
      );
      return previous ? [{ previous, check }] : [];
    });
  });
  return { byParagraph, changes };
}
