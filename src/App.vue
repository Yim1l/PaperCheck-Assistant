<script setup lang="ts">
import { shallowRef, onUnmounted, computed, ref, watch, nextTick } from "vue";
import { EditorContent, useEditor } from "@tiptap/vue-3";
import StarterKit from "@tiptap/starter-kit";
import { Extension } from "@tiptap/core";
import { initialSpan, locate, remap, type Span } from "./lib/anchors";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { useReviewIndex } from "./lib/useReviewIndex";
import { diffChars } from "diff";
import { streamReview, type ReviewEvent } from "./lib/streamReview";
import {
  align,
  planReview,
  restoreFinding,
  reconcile,
  type Check,
  type Finding as Issue,
  type Snapshot as Round,
} from "./lib/revisions";
const sample = [
  "摘要",
  "在 800 个节点下，本文方法使节点存活率相对提升18.6%。",
  "01   实验设置",
  "固定节点分布与初始电量，以距离优先算法为对照，重复运行调度仿真。",
  "无人机从充电站出发，依次为提出请求的传感器补充电量。调度器根据节点剩余电量和预计飞行时间确定服务顺序。",
  "若多个节点同时发出请求，优先处理预计最早耗尽电量的节点。剩余电量充足的节点可等待下一轮服务。",
  "两种策略使用相同的飞行速度和充电功率。每轮仿真结束后，将所有节点恢复到初始状态。",
  "02   实验结果",
  "在 800 个节点下，节点存活率由70.0%提升至80.5%。",
  "两种策略的差异主要出现在请求集中的时段。距离优先策略连续服务附近节点，部分远端节点在无人机抵达前已耗尽电量。",
  "03   局限性",
  "本研究仅考虑单架无人机，未模拟多架无人机同时接受请求时的任务分配。",
  "仿真还假定节点位置不变，且飞行路径不受障碍物影响。后续将引入动态路径约束，分析绕行对充电顺序的影响。",
  "04   结论",
  "新方法效果很好。",
];
const publicDemo = import.meta.env.MODE === "pages";
const demo = new URLSearchParams(location.search).get("demo") === "1";
import { historyExample } from "./lib/historyExample";
const example = new URLSearchParams(location.search).get("demo") === "history";
const draftKey = example
  ? "papercheck-history-demo"
  : demo
    ? "papercheck-example"
    : "papercheck-v2";
const taskKey = example
  ? "historyReview"
  : demo
    ? "exampleReview"
    : "activeReview";
const saved =
  JSON.parse(localStorage.getItem(draftKey) || "null") ??
  (example ? historyExample() : {});
function resetExample() {
  if (!example || busy.value) return;
  window.removeEventListener("pagehide", persist);
  clearTimeout(timer);
  localStorage.removeItem(draftKey);
  location.reload();
}
const lines = ref<string[]>(saved.lines || sample),
  goal = ref<string>(
    saved.goal || "核对摘要和实验结果中的存活率提升比例，并检查口语化表达。",
  );
const rounds = ref<Round[]>(saved.rounds || []),
  issues = ref<Issue[]>(rounds.value[0]?.issues || []);
const checks = ref<Check[]>(rounds.value[0]?.checks ?? []);
const targets = computed(() =>
  goal.value
    .split(/\r?\n/)
    .map((s) =>
      s
        .trim()
        .match(/^核验[：:]\s*(.+)/)?.[1]
        ?.trim(),
    )
    .filter(Boolean),
);
const checkGoal = ref<string | undefined>(rounds.value[0]?.goal);
const showChecks = computed(
  () => checkGoal.value === goal.value && targets.value.length > 0,
);
function addCheck() {
  const candidate =
    lines.value.find(
      (s, i) =>
        /^(摘要|结论)/.test(s.trim()) &&
        s.length > 6 &&
        !goal.value.includes(s.slice(0, 120)),
    ) ||
    lines.value.find(
      (s, i) =>
        i > 0 &&
        /^(摘要|结论)$/.test(lines.value[i - 1].trim()) &&
        !goal.value.includes(s.slice(0, 120)),
    );
  goal.value =
    goal.value.trimEnd() +
    (goal.value.trim() ? "\n核验：" : "核验：") +
    (candidate?.slice(0, 120) || "结论是否超出实验条件支持的范围？");
}
const base = ref<string[]>(rounds.value[0]?.lines || []),
  supportsChecks = ref(false),
  mode = ref<boolean>(),
  busy = ref(false),
  log = ref<string[]>([]),
  tab = ref(example ? "复查清单" : "正文"),
  selected = ref(-1),
  status = ref(rounds.value[0]?.summary || "准备就绪"),
  valid = ref(!!rounds.value.length);
(publicDemo ? Promise.resolve({mock:true, checklist:false}) : fetch("/api/mode").then((r) => r.json()))
  .then((r) => {
    mode.value = r.mock;
    supportsChecks.value = !!r.checklist;
    const pending = JSON.parse(sessionStorage.getItem(taskKey) || "null");
    if (pending) void run(false, pending);
  })
  .catch(() => (status.value = "请启动本地服务"));
const doc = (a: string[]) => ({
  type: "doc",
  content: a.map((text) => ({
    type: "paragraph",
    content: text ? [{ type: "text", text }] : [],
  })),
});
const prior = computed(() =>
  rounds.value[0]?.lines.join("\n") === lines.value.join("\n")
    ? rounds.value[1]
    : rounds.value[0],
);

const comparison = computed(() => align(prior.value?.lines || [], lines.value));

const mapping = computed(() => align(base.value, lines.value, false).exact);
// Anchors belong to the working copy, never mutate a saved review.
let spans = new Map<Issue, Span>();
let previous:
  | {
      issues: Issue[];
      checks: Check[];
      base: string[];
      goal: string | undefined;
      spans: Map<Issue, Span>;
    }
  | undefined;
function spanFor(i: Issue) {
  const span = spans.get(i);
  if (span) return span;
  const n = mapping.value.get(i.paragraph);
  return n ? initialSpan(i, position(n)) : undefined;
}
function anchor(i: Issue) {
  const span = spanFor(i);
  return span && locate(span, offsets.value, lines.value, i.quote);
}
function accepted(i: Issue) {
  const span = spans.get(i);
  return !!(
    span?.adopted && locate(span, offsets.value, lines.value, i.replacement)
  );
}
const offsets = computed(() => {
  let pos = 1;
  return lines.value.map((line) => {
    const from = pos;
    pos += line.length + 2;
    return from;
  });
});

issues.value.forEach((i, k) => {
  const span = saved.spans?.[k];
  if (span && Number.isInteger(span.from) && Number.isInteger(span.to))
    spans.set(i, span);
});
const edited = computed(
  () =>
    lines.value.join("\n") !== rounds.value[0]?.lines.join("\n") ||
    goal.value !== rounds.value[0]?.goal,
);
const historical = shallowRef(new Map<number, Span>(saved.historical ?? []));
const report = computed(() =>
  rounds.value[1] ? reconcile(rounds.value[1], rounds.value[0]) : null,
);
type HistoryRow = NonNullable<typeof report.value>["history"][number];
const oldLocations = computed(
  () => align(rounds.value[1]?.lines ?? [], lines.value, false).exact,
);
function historyInfo(h: HistoryRow) {
  const i = h.i,
    tracked = historical.value.get(h.id);
  const n = oldLocations.value.get(i.paragraph);
  const span = tracked ?? (n ? initialSpan(i, position(n)) : undefined);
  const adopted = !!(
    !i.wasAccepted &&
    tracked?.adopted &&
    locate(tracked, offsets.value, lines.value, i.replacement)
  );
  const restored = rounds.value[0].restored?.includes(h.id);
  let reason = "";
  if (h.match !== undefined) reason = "请以本轮批注为准";
  else if (i.wasAccepted || adopted)
    reason = i.wasAccepted ? "上轮已采纳" : "已采纳历史建议";
  else if (i.ignored && !restored) reason = "上轮已忽略";
  else if (h.state === "已确认解决") reason = "已确认解决";
  else if (
    !i.replacement ||
    i.replacement === i.quote ||
    /[\r\n]/.test(i.replacement)
  )
    reason = "无可直接采纳的替换文本";
  else if (h.state === "要求已变" || goal.value !== rounds.value[0].goal)
    reason = "审校要求已变化";
  else if (
    h.evidenceChanged ||
    i.evidence.some((id) => !oldLocations.value.has(id))
  )
    reason = "依据已变化，请重新核验";
  else if (!span || !locate(span, offsets.value, lines.value, i.quote))
    reason = "原句已变化或无法唯一定位";
  else {
    const line =
      lines.value[locate(span, offsets.value, lines.value, i.quote)! - 1];
    if (line.indexOf(i.quote) !== line.lastIndexOf(i.quote))
      reason = "原句重复，无法唯一定位";
    else if (
      issues.value.some((other) => {
        const r = range(other);
        return r && r.from < span.to && r.to > span.from;
      })
    )
      reason = "与本轮批注重叠，请先查看本轮意见";
  }
  return { span, reason, restored, adopted };
}
function restoreIgnored(h: HistoryRow) {
  const r = rounds.value[0];
  r.restored = [...new Set([...(r.restored ?? []), h.id])];
}
function acceptHistory(h: HistoryRow) {
  if (
    busy.value ||
    !valid.value ||
    !editor.value ||
    report.value?.history[h.id]?.i !== h.i
  )
    return;
  const { span, reason } = historyInfo(h);
  if (!span || reason) return;
  const tr = closeHistory(editor.value.state.tr).setMeta(
    "historySuggestion",
    h.id,
  );
  editor.value.view.dispatch(
    tr.insertText(h.i.replacement, span.from, span.to),
  );
  editor.value.view.dispatch(closeHistory(editor.value.state.tr));
  persist();
}
const historyRows = computed(
  () =>
    report.value?.history.map((h) => {
      const info = historyInfo(h);
      const state =
        h.state !== "待确认"
          ? h.state
          : info.adopted
            ? "已采纳历史建议"
            : h.i.wasAccepted
              ? "上轮已采纳"
              : h.i.ignored && !info.restored
                ? "上轮已忽略"
                : h.state;
      return { ...h, ...info, state };
    }) ?? [],
);
const onlyChanged = ref(false);
const serial = (k: number) => rounds.value[k].serial ?? rounds.value.length - k;
function confirmFixed(id: number) {
  const r = rounds.value[0];
  r.confirmed = r.confirmed?.includes(id)
    ? r.confirmed.filter((n) => n !== id)
    : [...(r.confirmed || []), id];
}
function restore(r: Round) {
  if (edited.value && !confirm("用历史版本覆盖当前草稿和审校要求？")) return;
  editor.value
    ?.chain()
    .setMeta("replaceDraft", true)
    .setContent(doc(r.lines))
    .run();
  goal.value = r.goal;
  tab.value = "正文";
}
function reason(i: Issue) {
  if (!range(i)) return "原句已改或无法唯一定位";
  if (i.evidence.some((n) => !mapping.value.has(n)))
    return "关联证据已改或移除";
  return "审校要求已变";
}
function position(n: number) {
  return offsets.value[n - 1];
}
function range(i: Issue) {
  const span = spanFor(i);
  if (span && locate(span, offsets.value, lines.value, i.quote))
    return { from: span.from, to: span.to };
}
function stale(i: Issue) {
  return (
    !range(i) ||
    i.evidence.some((n) => !mapping.value.has(n)) ||
    (!busy.value && goal.value !== rounds.value[0]?.goal)
  );
}
let cached: DecorationSet | undefined;
const issueKeys = computed(() => new Map(issues.value.map((i, k) => [i, k])));
const { byParagraph, changes } = useReviewIndex(issues, rounds);
function decoration(k: number, size: number) {
  const i = issues.value[k];
  const r = range(i);
  if (!r || stale(i) || i.ignored || r.to > size) return [];
  return [
    Decoration.inline(
      r.from,
      r.to,
      { class: selected.value === k ? "chosen" : "flag", "data-id": String(k) },
      { id: k },
    ),
  ];
}
const touched = new Set<number>();
const moved = new Set<number>();
function updateMarks(
  old: string[],
  current: string[],
  before: Map<number, number>,
) {
  const affected = new Set(moved);
  moved.clear();
  if (!cached || old.length !== current.length || !touched.size) {
    touched.clear();
    refreshMarks();
    return;
  }
  const after = mapping.value;
  for (const [n, keys] of byParagraph.value) {
    const a = before.get(n),
      b = after.get(n);
    if (
      a !== b ||
      touched.has(n) ||
      (a && touched.has(a)) ||
      (b && touched.has(b))
    )
      for (const k of keys) affected.add(k);
  }
  touched.clear();
  const e = editor.value;
  if (!affected.size || !e) return;
  const doc = e.state.doc;
  cached = cached
    .remove(cached.find(undefined, undefined, (s) => affected.has(s.id)))
    .add(
      doc,
      [...affected].flatMap((k) => decoration(k, doc.content.size)),
    );
  e.view.dispatch(e.state.tr.setMeta("addToHistory", false));
}
const marks = Extension.create({
  name: "reviewMarks",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        state: {
          init: () => null,
          apply(tr) {
            if (tr.docChanged && cached) {
              cached = cached.map(tr.mapping, tr.doc);
              tr.mapping.maps.forEach((step, i) =>
                step.forEach((_a, _b, from, to) => {
                  const rest = tr.mapping.slice(i + 1);
                  const start = tr.doc.resolve(rest.map(from, -1)).index(0);
                  const end = tr.doc.resolve(rest.map(to, 1)).index(0);
                  for (let j = start; j <= end; j++) touched.add(j + 1);
                }),
              );
            }
            return null;
          },
        },
        props: {
          decorations(state) {
            if (cached) return cached;
            const list = issues.value.flatMap((_, k) =>
              decoration(k, state.doc.content.size),
            );
            return (cached = DecorationSet.create(state.doc, list));
          },
          handleClick(_, __, e) {
            const id = (e.target as HTMLElement).dataset.id;
            if (id != null) {
              filter.value = "全部";
              selected.value = +id;
              page.value = Math.floor(+id / pageSize);
              nextTick(() =>
                document
                  .getElementById("i" + id)
                  ?.scrollIntoView({ block: "nearest" }),
              );
              document
                .getElementById("i" + id)
                ?.scrollIntoView({ block: "nearest" });
            }
            return false;
          },
        },
      }),
    ];
  },
});
const editor = useEditor({
  extensions: [
    StarterKit.configure({
      heading: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      blockquote: false,
      codeBlock: false,
      horizontalRule: false,
      hardBreak: false,
      bold: false,
      italic: false,
      link: false,
      underline: false,
      strike: false,
      code: false,
    }),
    marks,
  ],
  content: doc(lines.value),
  onUpdate({ editor, transaction }) {
    const a: string[] = [];
    editor.state.doc.forEach((n) => a.push(n.textContent));
    const old = lines.value,
      before = mapping.value;
    const oldOffsets = offsets.value;
    const structural = old.length !== a.length;
    const replaced = transaction.getMeta("replaceDraft");
    function move(
      list: Issue[],
      tracked: Map<Issue, Span>,
      exact: Map<number, number>,
    ) {
      if (replaced) {
        tracked.clear();
        return;
      }
      const update = (issue: Issue, k: number) => {
        const n = exact.get(issue.paragraph);
        const span =
          tracked.get(issue) ??
          (n ? initialSpan(issue, oldOffsets[n - 1]) : undefined);
        if (!span) return;
        const next = remap(span, transaction.mapping);
        if (transaction.getMeta("adopt") === issue) next.adopted = true;
        if (list === issues.value) {
          const at = locate(span, oldOffsets, old, issue.quote);
          if (!at || touched.has(at)) moved.add(k);
        }
        tracked.set(issue, next);
      };
      // Exact paragraphs already follow the document via paragraph alignment.
      // Only keep explicit anchors for edited or previously moved quotes.
      if (structural || list !== issues.value) list.forEach(update);
      else {
        const affected = new Set<number>();
        for (const [id, keys] of byParagraph.value) {
          const n = exact.get(id);
          if (n && touched.has(n)) for (const k of keys) affected.add(k);
        }
        for (const i of tracked.keys()) {
          const k = issueKeys.value.get(i);
          if (k !== undefined) affected.add(k);
        }
        for (const k of affected) update(list[k], k);
      }
    }
    const id = transaction.getMeta("historySuggestion");
    if (replaced) historical.value = new Map();
    else if (historical.value.size || id !== undefined) {
      const next = new Map<number, Span>();
      historical.value.forEach((span, k) =>
        next.set(k, remap(span, transaction.mapping)),
      );
      if (id !== undefined) {
        const h = report.value!.history[id];
        const span = historyInfo(h).span!;
        next.set(id, { ...remap(span, transaction.mapping), adopted: true });
      }
      historical.value = next;
    }
    move(issues.value, spans, before);
    if (previous)
      move(
        previous.issues,
        previous.spans,
        align(previous.base, old, false).exact,
      );
    lines.value = a;
    updateMarks(old, a, before);
  },
});

function refreshMarks() {
  cached = undefined;
  const e = editor.value;
  if (e && !e.isDestroyed)
    e.view.dispatch(e.state.tr.setMeta("addToHistory", false));
}
watch([selected, goal, busy, rounds], refreshMarks);
watch(issues, refreshMarks, { deep: true });
let timer: ReturnType<typeof setTimeout>;
function persist() {
  clearTimeout(timer);
  try {
    localStorage.setItem(
      draftKey,
      JSON.stringify({
        lines: lines.value,
        goal: goal.value,
        rounds: rounds.value,
        historical: Array.from(historical.value),
        spans: previous
          ? previous.issues.map((i) => previous!.spans.get(i))
          : issues.value.map((i) => spans.get(i)),
      }),
    );
  } catch {
    status.value = "本地空间不足，未保存";
  }
}

function scheduleSave() {
  clearTimeout(timer);
  timer = setTimeout(persist, 250);
}
watch([lines, goal], scheduleSave);
watch(rounds, scheduleSave, { deep: true });
window.addEventListener("pagehide", persist);
onUnmounted(() => {
  persist();
  window.removeEventListener("pagehide", persist);
});

async function jump(n?: number, k = -1) {
  if (!n) return;
  tab.value = "正文";
  selected.value = k;
  await nextTick();
  editor.value?.commands.focus(
    k >= 0 && anchor(issues.value[k]) === n
      ? (range(issues.value[k])?.from ?? position(n))
      : position(n),
  );
  editor.value?.view.dom.children[n - 1]?.scrollIntoView({
    block: "center",
    behavior: "smooth",
  });
}
function accept(i: Issue) {
  const r = range(i);
  if (r && valid.value && !stale(i) && !/[\r\n]/.test(i.replacement)) {
    const e = editor.value;
    if (!e || !i.replacement) return;
    const tr = closeHistory(e.state.tr).setMeta("adopt", i);
    e.view.dispatch(tr.insertText(i.replacement, r.from, r.to));
    e.view.dispatch(closeHistory(e.state.tr));
    e.commands.focus();
  }
}
let abort: AbortController;
const stopping = ref(false);
function stopReview() {
  stopping.value = true;
  status.value = "正在停止…";
  abort.abort();
}

const livePlan = computed(() =>
  rounds.value.length && edited.value && rounds.value[0].goal === goal.value
    ? planReview(rounds.value[0], lines.value)
    : null,
);
// Keep dependency expansion off the typing path. Never send a debounced snapshot.
const plan = shallowRef(livePlan.value);
watch([lines, goal, rounds], (_, __, cleanup) => {
  plan.value = null;
  const timer = setTimeout(() => {
    plan.value = livePlan.value;
  }, 180);
  cleanup(() => clearTimeout(timer));
});
const blocked = computed(
  () =>
    busy.value ||
    mode.value === undefined ||
    !goal.value.trim() ||
    targets.value.length > 8 ||
    !lines.value.some((s) => s.trim()),
);
const hint = computed(() => {
  if (busy.value) return "审校进行中";
  if (mode.value === undefined) return "等待服务连接";
  if (!lines.value.some((s) => s.trim())) return "请先输入正文";
  if (!goal.value.trim()) return "请填写审校要求";
  if (targets.value.length > 8) return "核验项不能超过 8 条";
  if (!rounds.value.length) return "请先完成一次全文审校";
  if (goal.value !== rounds.value[0].goal) return "审校要求已变，请全文审校";
  if (!edited.value) return "修改正文后可增量复查";
  if (!plan.value) return "正在分析改动…";
  if (!plan.value.ids.length || plan.value.ids.length >= lines.value.length)
    return "复查范围覆盖全文，请全文审校";
  return "";
});
async function run(
  partial = false,
  resume?: {
    id: string;
    context: {
      request: { goal: string; lines: string[] };
      scope: ReturnType<typeof planReview> | null;
    };
  },
) {
  if (busy.value) return;
  const scope = resume ? resume.context.scope : partial ? livePlan.value : null;
  if (partial && (!scope?.ids.length || scope.ids.length >= lines.value.length))
    return;
  const ids = scope?.ids;
  const legacyIds = scope && !scope.changed ? ids : undefined;

  if (!resume && targets.value.length && !supportsChecks.value) {
    status.value = "逐项核验需重启新版真实后端并刷新页面";
    return;
  }
  if (
    !resume &&
    mode.value === false &&
    !confirm(
      (ids
        ? "全文将提交到本机服务，先向 DeepSeek 提供 " +
          ids.length +
          " 段预览，模型可按需检索和读取全文中的其他段落。增量复查可能遗漏关联。"
        : "将发送全文。") +
        "审校要求也将发送至 DeepSeek，消耗 API 额度。确认已脱敏并开始？",
    )
  )
    return;
  filter.value = "全部";
  selected.value = -1;
  page.value = 0;
  const request = resume?.context.request ?? {
    goal: goal.value,
    lines: [...lines.value],
  };
  const acceptedBefore = issues.value.map((i) => accepted(i));
  previous = {
    issues: issues.value,
    checks: checks.value,
    base: base.value,
    goal: checkGoal.value,
    spans,
  };
  checks.value = [];
  checkGoal.value = request.goal;
  base.value = request.lines;
  spans = new Map();
  issues.value = [...(scope?.retained || [])];
  busy.value = true;
  valid.value = false;
  log.value = [];
  status.value = "核验中…";
  abort = new AbortController();
  try {
    const impacts = (scope ?? livePlan.value)?.impacts ?? [];
    const revisit = impacts.map(({ item, links }) => ({
      item,
      paragraphs: links.flatMap((l) => (l.current ? [l.current] : [])),
      missing: links.some((l) => !l.current),
    }));
    const payload = JSON.stringify(
      ids
        ? {
            goal: request.goal,
            partial: true,
            revisit,
            lines: request.lines,
            candidates: ids,
            changed: scope?.changed,
          }
        : { ...request, revisit },
    );
    let summary = "";
    const review = publicDemo ? (await import("./lib/publicDemo")).simulate : streamReview;
    await review(
      payload,
      abort.signal,
      (data) => {
        abort.signal.throwIfAborted();
        const x = JSON.parse(data) as ReviewEvent;
        if (x.type === "queued")
          status.value = "等待审校 · 前方排队 " + x.ahead + " 项";
        if (x.type === "running") status.value = "核验中…";
        if (x.type === "check") {
          const c = x.check;
          checks.value.push(
            legacyIds ? { ...c, ...restoreFinding(c, legacyIds) } : c,
          );
        }
        if (x.type === "issue") {
          const issue = legacyIds
            ? restoreFinding(x.issue, legacyIds)
            : x.issue;
          const old = issues.value.findIndex(
            (i) =>
              i.reused &&
              i.paragraph === issue.paragraph &&
              i.start === issue.start &&
              i.quote === issue.quote,
          );
          if (old >= 0) issues.value.splice(old, 1, issue);
          else issues.value.push(issue);
        }
        if (x.type === "step" && x.name === "read") {
          if (legacyIds) x.args.paragraph = legacyIds[x.args.paragraph - 1];
          else if (ids && !ids.includes(x.args.paragraph))
            log.value.push("补查候选范围外的第 " + x.args.paragraph + " 段");
        }
        if (x.type === "step")
          log.value.push(
            (
              {
                read: "阅读段落",
                search: "检索",
                change: "计算相对变化",
                finish: "完成",
              } as Record<string, string>
            )[x.name] +
              " " +
              Object.values(x.args).join(" · "),
          );
        if (x.type === "usage") log.value.push(x.tokens + " tokens");
        if (x.type === "warning") log.value.push(x.result);
        if (x.type === "error") throw Error(x.message);
        if (x.type === "done") summary = x.summary;
      },
      () => {
        status.value = "连接中断，正在续收结果…";
      },
      { request, scope },
      resume?.id,
      taskKey,
    );
    abort.signal.throwIfAborted();
    if (targets.value.length && checks.value.length !== targets.value.length)
      throw Error("清单未完成");
    if (!summary) throw Error("连接中断");
    if (ids)
      summary =
        "增量复查 · 初选 " +
        ids.length +
        "/" +
        request.lines.length +
        " 段，沿用 " +
        issues.value.filter((i) => i.reused).length +
        " 条旧意见。" +
        summary;
    const priorSpans = new Map<number, Span>();
    previous.issues.forEach((i, k) => {
      if (acceptedBefore[k]) i.wasAccepted = true;
      const tracked = previous!.spans.get(i);
      if (tracked) priorSpans.set(k, tracked);
    });
    historical.value = priorSpans;
    rounds.value = [
      {
        serial: rounds.value.length ? serial(0) + 1 : 1,
        ...request,
        checks: checks.value,
        issues: issues.value,
        summary,
      },
      ...rounds.value,
    ].slice(0, 5);
    // Carry an explicit dismissal only for the same suggestion and evidence.
    if (
      previous.issues.some((i) => i.ignored) &&
      rounds.value[1]?.goal === request.goal
    ) {
      const exact = align(previous.base, request.lines, false).exact;
      for (const h of report.value?.history ?? []) {
        if (!h.i.ignored || h.match === undefined) continue;
        const current = issues.value[h.match];
        if (
          exact.get(h.i.paragraph) === current.paragraph &&
          current.start === h.i.start &&
          current.replacement === h.i.replacement &&
          current.reason === h.i.reason &&
          current.evidence.length === h.i.evidence.length &&
          h.i.evidence.every((id, k) => exact.get(id) === current.evidence[k])
        )
          current.ignored = true;
      }
    }
    valid.value = true;
    if (rounds.value.length > 1 && !edited.value) tab.value = "复查清单";
    status.value = summary;
  } catch (e) {
    issues.value = previous.issues;
    checks.value = previous.checks;
    base.value = previous.base;
    checkGoal.value = previous.goal;
    spans = previous.spans;
    valid.value = !!rounds.value.length;
    status.value = abort.signal.aborted
      ? valid.value
        ? "已停止，已恢复上轮结果"
        : "已停止"
      : "未完成 · " + (e as Error).message;
  } finally {
    previous = undefined;
    stopping.value = false;
    busy.value = false;
  }
}
function downloadDraft() {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([lines.value.join("\n")], { type: "text/plain;charset=utf-8" }),
  );
  a.download = "PaperCheck-修订稿.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const filter = ref("全部");
const page = ref(0),
  pageSize = 20;
const filtered = computed(() =>
  issues.value
    .map((i, k) => ({ i, k }))
    .filter(({ i }) => filter.value === "全部" || category(i) === filter.value),
);
const pages = computed(() => Math.ceil(filtered.value.length / pageSize));
watch(pages, (n) => (page.value = Math.max(0, Math.min(page.value, n - 1))));
watch(filter, () => (page.value = 0), { flush: "sync" });
const visible = computed(() =>
  filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize),
);
function category(i: Issue) {
  if (accepted(i) || i.ignored) return "已处理";
  return stale(i) ? "待复查" : "待处理";
}
async function load(e: Event) {
  const input = e.target as HTMLInputElement,
    f = input.files?.[0];
  if (f && f.size < 200000) {
    editor.value
      ?.chain()
      .setMeta("replaceDraft", true)
      .setContent(doc((await f.text()).split(/\r?\n/)))
      .run();
    tab.value = "正文";
  } else if (f) status.value = "文件请小于 200 KB";
  input.value = "";
}
</script>
<template>
  <header>
    <b>◩　PaperCheck</b><span>论文审校与修订</span
    ><small>{{
      mode === undefined ? "连接中" : publicDemo ? "浏览器模拟 · 不上传正文" : mode ? "本地模拟" : "DeepSeek"
    }}</small>
    <button @click="downloadDraft">导出正文</button
    ><label
      >导入新版<input
        hidden
        type="file"
        accept=".txt,.md"
        @change="load"
        :disabled="busy"
    /></label>
    <button v-if="busy" :disabled="stopping" @click="stopReview">停止</button>
    <button class="primary" :disabled="blocked" @click="run()">全文审校</button>
    <div class="partial">
      <button
        aria-describedby="scope-hint"
        :disabled="!!hint"
        @click="run(true)"
      >
        增量复查
      </button>
      <div id="scope-hint" aria-live="polite">
        {{ hint || "初选 " + plan?.ids.length + "/" + lines.length + " 段" }}
      </div>
    </div>
  </header>
  <main>
    <aside>
      <a v-if="mode && !demo" href="?demo=1" target="_blank" rel="noopener"
        >打开独立示例 ↗</a
      >
      <p v-if="demo">
        独立示例 · 全文审校后，将实验结果中的 80.5% 改为
        84.0%，再点增量复查，核对摘要中的提升比例。
      </p>
      <template v-if="example">
        <p>
          历史建议演示 · 两轮模拟记录，独立保存。可试用采纳、撤销和恢复忽略。
        </p>
        <button :disabled="busy" @click="resetExample">重置演示</button>
      </template>
      <a v-else-if="mode" href="?demo=history" target="_blank" rel="noopener"
        >历史建议演示 ↗</a
      >
      <h4>文档目录</h4>
      <template v-for="(s, j) in lines" :key="j"
        ><button v-if="s && s.length < 24" @click="jump(j + 1)">
          {{ s }}
        </button></template
      >
      <h4>审校要求</h4>
      <textarea
        aria-label="审校要求"
        v-model="goal"
        maxlength="1500"
        :disabled="busy"
        rows="6"
      />
      <template v-if="mode === false">
        <button :disabled="busy" @click="goal = '仅润色语言，保留事实和数值。'">
          仅润色语言
        </button>
        <button
          :disabled="busy"
          @click="
            goal =
              '检查论文中结论的依据。\n核验：摘要和结论的适用范围是否超出实验条件？\n核验：摘要中的效果描述是否有实验结果支持？'
          "
        >
          核验结论与依据
        </button>
        <button :disabled="busy || targets.length >= 8" @click="addCheck">
          ＋ 添加核验项
        </button>
        <p>
          每行以「核验：」开头，可编辑或删除，最多 8
          项。可核对实验条件、结论范围或数据。
        </p>
        <p v-if="targets.length > 8">请将清单缩减到 8 项以内。</p>
      </template>
      <p>支持 TXT、Markdown 纯文本。当前稿和最近五轮结果保存在此浏览器。</p>
      <section v-if="!busy && plan?.impacts.length" class="impact checklist">
        <h4>改稿影响 · {{ plan.impacts.length }} 项待复查</h4>
        <p v-if="plan.uncertain">原文或证据无法可靠定位，请全文复查。</p>
        <details v-for="i in plan.impacts" :key="i.item" open>
          <summary>{{ i.label }}（上轮{{ i.previous }}）</summary>
          <button
            v-for="l in i.links"
            :key="l.old"
            :disabled="!l.current"
            @click="jump(l.current)"
          >
            {{ l.claim ? "结论" : "证据" }} ·
            {{
              l.current
                ? "第" + l.current + "段 ↗"
                : "旧稿第" + l.old + "段无法定位"
            }}
            {{ l.changed && l.current ? "已修改" : "" }}
          </button>
        </details>
      </section>
      <h4>审校历史</h4>
      <button
        v-for="(r, k) in rounds"
        :key="k"
        :disabled="busy"
        @click="
          restore(r);
          tab = '正文';
        "
      >
        恢复第 {{ serial(k) }} 稿 · {{ r.issues.length }} 项
      </button>
    </aside>
    <section>
      <nav>
        <button
          v-for="t in ['正文', '版本对照', '复查清单']"
          :class="{ active: tab === t }"
          @click="tab = t"
        >
          {{ t }}</button><span>{{ lines.join("").length }} 字</span
        ><button @click="editor?.chain().focus().undo().run()">↶ 撤销</button
        ><button @click="editor?.chain().focus().redo().run()">↷ 重做</button>
      </nav>
      <article v-show="tab === '正文'">
        <EditorContent :editor="editor" />
      </article>

      <article v-if="tab === '版本对照'" class="compare">
        <h3>上一稿与当前稿</h3>
        <p v-if="!prior">完成一次审校再编辑，即可对照改动。</p>
        <template v-else>
          <button @click="onlyChanged = !onlyChanged">
            {{ onlyChanged ? "显示全部" : "仅看改动" }} ·
            {{ comparison.rows.filter((r) => r.changed).length }} 行变化
          </button>
          <div class="pair"><b>上一稿</b><b>当前稿</b></div>
          <template v-for="(row, j) in comparison.rows" :key="j">
            <div v-if="row.changed || !onlyChanged" class="pair">
              <div :class="{ del: row.changed && row.left }">
                {{ row.left ? prior.lines[row.left - 1] : "—" }}
              </div>
              <button
                :class="{ add: row.changed && row.right }"
                :disabled="!row.right"
                @click="jump(row.right)"
              >
                {{ row.right ? lines[row.right - 1] : "—" }}
              </button>
            </div></template
          ></template
        >
      </article>
      <article v-if="tab === '复查清单'" class="compare">
        <h3>改稿复查</h3>
        <p v-if="!report">完成两轮审校后，在这里逐条核对上轮意见。</p>
        <template v-else>
          <p>
            第 {{ serial(1) }} 稿 → 第 {{ serial(0) }} 稿 ·
            未再次检出的问题需作者确认
          </p>
          <p v-if="edited || !valid || busy">
            当前稿尚未完成复查。下方仅显示上两次成功记录。
          </p>
          <section v-if="changes.length" class="checklist">
            <strong>核验结论变化</strong>
            <details
              v-for="{ previous, check } in changes"
              :key="check.item"
              :open="previous.kind !== check.kind"
            >
              <summary>
                {{ check.label }} · {{ previous.kind }} →
                <b>{{ check.kind }}</b>
              </summary>
              <p>上轮 · {{ previous.reason }}</p>
              <p>本轮 · {{ check.reason }}</p>
              <button
                v-for="n in [check.paragraph, ...check.evidence]"
                :key="n"
                :disabled="edited || busy || !valid"
                @click="jump(n)"
              >
                {{ n === check.paragraph ? "原文" : "证据" }} · 第 {{ n }} 段 ↗
              </button>
            </details>
          </section>
          <div class="stats">
            <span
              v-for="name in [
                '已采纳历史建议',
                '上轮已采纳',
                '上轮已忽略',
                '再次检出',
                '沿用旧意见',
                '待确认',
                '已确认解决',
                '要求已变',
              ]"
              >{{ name }}
              {{ historyRows.filter((h) => h.state === name).length }}</span
            >
          </div>
          <div class="card history" v-for="h in historyRows" :key="h.id">
            <strong>{{ h.state }} · {{ h.i.kind }}</strong>
            <div>原句 · {{ h.i.quote }}</div>
            <p>{{ h.i.reason }}</p>
            <div v-if="h.i.replacement" class="suggestion">
              上轮建议 · {{ h.i.replacement }}
            </div>
            <template v-if="h.i.replacement && h.match === undefined">
              <button
                v-if="h.state === '上轮已忽略'"
                :disabled="busy || !valid"
                @click="restoreIgnored(h)"
              >
                恢复历史建议
              </button>
              <template v-else-if="h.state === '待确认'">
                <button
                  class="primary"
                  :disabled="!!h.reason || busy || !valid"
                  @click="acceptHistory(h)"
                >
                  采纳历史建议
                </button>
                <span v-if="h.reason" class="blocked">{{ h.reason }}</span>
              </template>
            </template>
            <div v-if="h.evidenceChanged && !h.reason.startsWith('依据')">
              关联证据已变化或无法定位
            </div>
            <button v-if="h.target && !edited" @click="jump(h.target, h.match)">
              当前段落 ↗ {{ lines[h.target - 1] }}
            </button>
            <p v-else-if="!h.target">无法可靠对应当前段落，请查看版本对照。</p>
            <p v-if="h.match !== undefined">
              本轮 · {{ rounds[0].issues[h.match].reason }}
              <span v-if="rounds[0].issues[h.match].ignored"
                >（已忽略，可在右侧恢复）</span
              >
            </p>
            <button
              v-if="
                [
                  '待确认',
                  '已确认解决',
                  '上轮已采纳',
                  '已采纳历史建议',
                ].includes(h.state)
              "
              :disabled="edited || busy || !valid"
              @click="confirmFixed(h.id)"
            >
              {{ h.state === "已确认解决" ? "撤销确认" : "确认已解决" }}
            </button>
          </div>
          <h4>本轮未匹配到历史的问题 · {{ report.fresh.length }}</h4>
          <button
            v-for="i in report.fresh"
            :disabled="edited"
            @click="jump(i.paragraph)"
          >
            {{ i.quote }} ↗
          </button>
        </template>
      </article>
    </section>
    <aside>
      <h3>审校意见 · {{ issues.length }}</h3>
      <div v-if="issues.length" class="filters">
        <button
          v-for="f in ['全部', '待处理', '待复查', '已处理']"
          :class="{ active: filter === f }"
          @click="filter = f"
        >
          {{ f }}
        </button>
      </div>

      <div v-if="showChecks" class="checklist">
        <strong
          >核验清单 · 已处理 {{ checks.length }} / {{ targets.length }}</strong
        >
        <p v-if="edited && !busy">以下为审校时的判断，正文已修改，请复查。</p>
        <details v-for="(label, k) in targets" :key="k">
          <summary>
            <b>{{
              !busy && plan?.impacts.some((i) => i.item === k + 1)
                ? "待复查"
                : (checks.find((c) => c.item === k + 1)?.kind ?? "未处理")
            }}</b>
            {{ label }}
          </summary>
          <div
            v-for="c in checks.filter((c) => c.item === k + 1)"
            :key="c.item"
          >
            <p>{{ c.reason }}</p>
            <button
              v-for="n in [c.paragraph, ...c.evidence]"
              :key="n"
              :disabled="!mapping.has(n)"
              @click="jump(mapping.get(n))"
            >
              {{ n === c.paragraph ? "原文" : "证据" }} · 第 {{ n }} 段 ↗
            </button>
          </div>
        </details>
      </div>
      <p role="status">{{ status }}</p>
      <p v-if="mode">模拟仅识别示例中的存活率句式与“效果很好”。</p>
      <div v-if="pages > 1" class="filters">
        <button :disabled="!page" @click="page--">上一页</button
        ><span>{{ page + 1 }} / {{ pages }}</span
        ><button :disabled="page + 1 >= pages" @click="page++">下一页</button>
      </div>
      <div
        v-for="{ i, k } in visible"
        :id="'i' + k"
        :key="k"
        class="card"
        :class="{ picked: selected === k }"
      >
        <strong
          >{{ i.kind }} ·
          {{
            accepted(i)
              ? "已采纳"
              : i.ignored
                ? "已忽略"
                : stale(i)
                  ? "待复查"
                  : (i.reused ? "沿用 · 第 " : "第 ") + anchor(i) + " 段"
          }}</strong
        >
        <p v-if="stale(i) && !accepted(i)">{{ reason(i) }}</p>
        <button :disabled="!range(i)" @click="jump(anchor(i), k)">
          “{{ i.quote }}” ↗
        </button>
        <div>{{ i.reason }}</div>
        <button
          v-for="n in i.evidence"
          :key="n"
          :disabled="!mapping.has(n)"
          @click="jump(mapping.get(n), k)"
        >
          证据 ↗ {{ base[n - 1] }}
        </button>
        <p v-if="i.replacement">
          <span
            v-for="(d, j) in diffChars(i.quote, i.replacement)"
            :key="j"
            :class="{ add: d.added, del: d.removed }"
            >{{ d.value }}</span
          >
        </p>
        <button
          v-if="i.replacement && !i.ignored && !accepted(i)"
          class="primary"
          :disabled="!valid || stale(i)"
          @click="accept(i)"
        >
          采纳
        </button>
        <button v-if="!accepted(i)" @click="i.ignored = !i.ignored">
          {{ i.ignored ? "恢复" : "忽略" }}
        </button>
      </div>
      <details v-if="log.length">
        <summary>执行记录 · {{ log.length }}</summary>
        <p v-for="s in log">{{ s }}</p>
      </details>
    </aside>
  </main>
</template>
