import { diffArrays, diffChars } from "diff";
export type Finding = {
  paragraph: number;
  quote: string;
  start: number;
  reason: string;
  replacement: string;
  evidence: number[];
  kind: string;
  ignored?: boolean;
  wasAccepted?: boolean;
  reused?: boolean;
};
export type Check = Finding & { item: number; label: string };
export type Snapshot = {
  checks?: Check[];
  lines: string[];
  issues: Finding[];
  goal: string;
  summary: string;
  serial?: number;
  confirmed?: number[];
  restored?: number[];
};
export function align(
  before: string[],
  after: string[],
  compareReplacements = true,
) {
  const rows: { left?: number; right?: number; changed: boolean }[] = [];
  const exact = new Map<number, number>(),
    paired = new Map<number, number>();
  let a = 0,
    b = 0;
  const parts = diffArrays(before, after);
  for (let j = 0; j < parts.length; j++) {
    const p = parts[j],
      next = parts[j + 1];
    if (p.removed && next?.added && p.count === next.count) {
      for (let k = 0; k < p.count; k++)
        rows.push({ left: ++a, right: ++b, changed: true });
      j++;
      continue;
    }
    for (let k = 0; k < p.count; k++) {
      const left = p.added ? undefined : ++a,
        right = p.removed ? undefined : ++b;
      rows.push({ left, right, changed: !!(p.added || p.removed) });
    }
  }
  const counts = (arr: string[]) => {
    const m = new Map<string, number>();
    for (const s of arr) m.set(s, (m.get(s) || 0) + 1);
    return m;
  };
  const old = counts(before),
    current = counts(after);
  const unchanged =
    before.length === after.length && before.every((s, i) => s === after[i]);
  for (const { left, right, changed } of rows) {
    if (!left || !right) continue;
    const s = before[left - 1],
      t = after[right - 1];
    if (!unchanged && (old.get(s) !== 1 || current.get(t) !== 1)) continue;
    if (!changed) exact.set(left, right);
    else {
      // Only pair similar replacements for comparison. Never reuse their edit ranges.
      if (
        !compareReplacements ||
        !s ||
        !t ||
        Math.max(s.length, t.length) > 6000
      )
        continue;
      const common =
        diffChars(s, t, { maxEditLength: 256 })?.reduce(
          (sum, d) => sum + (d.added || d.removed ? 0 : d.count),
          0,
        ) ?? 0;
      if (common < Math.max(s.length, t.length) * 0.55) continue;
    }
    paired.set(left, right);
  }
  return { rows, exact, paired };
}
export function reconcile(prev: Snapshot, current: Snapshot) {
  const { paired, exact } = align(prev.lines, current.lines);
  const matches = prev.issues.map((i) =>
    current.issues.flatMap((n, k) =>
      n.kind === i.kind &&
      n.paragraph === paired.get(i.paragraph) &&
      n.quote === i.quote
        ? [k]
        : [],
    ),
  );
  const used = new Set<number>();
  const history = prev.issues.map((i, id) => {
    const candidates = matches[id];
    const match =
      candidates.length === 1 &&
      matches.filter((a) => a.includes(candidates[0])).length === 1
        ? candidates[0]
        : undefined;
    const sameGoal = prev.goal === current.goal;
    if (match !== undefined && sameGoal) used.add(match);
    const evidenceChanged = i.evidence.some((n) => !exact.has(n));
    const state = !sameGoal
      ? "要求已变"
      : match !== undefined
        ? current.issues[match].reused
          ? "沿用旧意见"
          : "再次检出"
        : current.confirmed?.includes(id)
          ? "已确认解决"
          : "待确认";
    return {
      i,
      id,
      state,
      evidenceChanged,
      target: paired.get(i.paragraph),
      match: sameGoal ? match : undefined,
    };
  });
  return { history, fresh: current.issues.filter((_, k) => !used.has(k)) };
}

// Conservative scope for an explicitly requested partial review.
// Reuse only untouched findings with all recorded anchors intact.
export function planReview(prev: Snapshot, lines: string[]) {
  const { exact, paired } = align(prev.lines, lines);
  const impacts = (prev.checks ?? []).flatMap((c) => {
    const changed = [...new Set([c.paragraph, ...c.evidence])].filter(
      (n) => !exact.has(n),
    );
    if (!changed.length) return [];
    const links = [...new Set([c.paragraph, ...c.evidence])].map((old) => ({
      old,
      current: paired.get(old),
      changed: !exact.has(old),
      claim: old === c.paragraph,
    }));
    return [{ item: c.item, label: c.label, previous: c.kind, links }];
  });
  const uncertain = impacts.some((i) => i.links.some((l) => !l.current));
  const stable = new Set(exact.values());
  const changed: number[] = [];
  const scope = new Set<number>();
  const add = (n: number) => {
    if (n >= 1 && n <= lines.length) scope.add(n);
  };
  lines.forEach((s, j) => {
    if (!stable.has(j + 1)) {
      if (s.trim()) changed.push(j + 1);
      add(j);
      add(j + 1);
      add(j + 2);
    }
    if (/^(摘要|结论|abstract|conclusion|#{1,4} |\d+[.\s])/i.test(s.trim())) {
      add(j + 1);
      add(j + 2);
    }
  });

  // A previously correct claim may have no saved finding. Recheck passages
  // sharing an experimental metric with either side of a changed paragraph.
  const oldStable = new Set(exact.keys());
  const terms = (line: string) =>
    line
      .toLowerCase()
      .match(
        /实验条件|实验设置|对照组|基线|数据集|样本量|随机种子|训练集|测试集|适用范围|时间复杂度|存活率|准确率|召回率|精确率|吞吐量|等待时间|能耗|延迟|时延|耗时|丢包率|成功率|误差率|识别率|平均精度|survival rate|accuracy|recall|precision|latency|throughput|f1(?:-score)?/g,
      ) ?? [];

  // Only narrow common terms when both passages explicitly name a dataset.
  const tags = (s: string) =>
    Array.from(s.matchAll(/数据集\s*[:：]?\s*([a-z][a-z0-9_-]*)/gi), (m) =>
      m[1].toLowerCase(),
    );
  const index = new Map<string, number[]>();
  const labels = lines.map(tags);
  lines.forEach((s, i) => {
    for (const t of new Set(terms(s))) {
      if (!index.has(t)) index.set(t, []);
      index.get(t)!.push(i + 1);
    }
  });
  const expanded = new Set<string>();
  function expand(s: string) {
    const keys = tags(s);
    for (const term of terms(s)) {
      const list = index.get(term) ?? [];
      const narrow =
        list.length > Math.max(5, lines.length / 4) && keys.length > 0;
      const key = term + ":" + (narrow ? keys.join(",") : "*");
      if (expanded.has(key)) continue;
      expanded.add(key);
      for (const n of list) {
        const other = labels[n - 1];
        if (!narrow || !other.length || other.some((t) => keys.includes(t)))
          add(n);
      }
    }
  }
  const seeds = new Set(scope);
  prev.lines.forEach((s, i) => {
    if (!oldStable.has(i + 1)) expand(s);
  });
  // Positive findings also depend on evidence, even without an issue.
  for (const check of prev.checks ?? [])
    for (const id of [check.paragraph, ...check.evidence]) {
      const n = exact.get(id);
      if (n) {
        add(n);
        seeds.add(n);
      }
    }
  const anchors = prev.issues.map((i) =>
    [i.paragraph, ...i.evidence].map((n) => exact.get(n)),
  );
  // Each paragraph points back to every claim that uses it. Visit each group once.
  const reverse = new Map<number, number[]>();
  const pending = new Set<number>();
  anchors.forEach((group, k) => {
    for (const n of group) {
      if (!n) {
        pending.add(k);
        continue;
      }
      if (!reverse.has(n)) reverse.set(n, []);
      reverse.get(n)!.push(k);
    }
  });
  for (const n of seeds) expand(lines[n - 1]);
  const visited = new Set<number>();
  function include(k: number) {
    if (visited.has(k)) return;
    visited.add(k);
    for (const n of anchors[k])
      if (n) {
        add(n);
        expand(lines[n - 1]);
      }
  }
  pending.forEach(include);
  // Set iterators visit newly appended entries, including transitive dependencies.
  for (const n of scope) for (const k of reverse.get(n) ?? []) include(k);
  const retained = prev.issues.flatMap((i, k) => {
    const [paragraph, ...evidence] = anchors[k];
    if (!paragraph || scope.has(paragraph)) return [];
    return [{ ...i, reused: true, paragraph, evidence: evidence as number[] }];
  });
  // Missing or ambiguous old blocks might remove the only supporting evidence.
  const full =
    exact.size !== prev.lines.length && lines.length !== prev.lines.length;
  return full || uncertain
    ? {
        changed,
        impacts,
        uncertain,
        ids: lines.map((_, i) => i + 1),
        retained: [],
      }
    : {
        changed,
        impacts,
        uncertain,
        ids: [...scope].sort((a, b) => a - b),
        retained,
      };
}

export function restoreFinding(issue: Finding, ids: number[]): Finding {
  return {
    ...issue,
    paragraph: ids[issue.paragraph - 1],
    evidence: issue.evidence.map((n) => ids[n - 1]),
    reason: issue.reason.replace(/\[段(\d+)\]/g, (raw, n) =>
      ids[Number(n) - 1] ? "[段" + ids[Number(n) - 1] + "]" : raw,
    ),
  };
}
