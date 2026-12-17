import type { streamReview, ReviewEvent } from "./streamReview";
export const simulate: typeof streamReview = async (body, signal, send) => {
  const { lines, candidates }: { lines: string[]; candidates?: number[] } =
    JSON.parse(body);
  const emit = (e: ReviewEvent) => {
    signal.throwIfAborted();
    send(JSON.stringify(e));
  };
  emit({ type: "running" });
  const rows = lines
    .map((text, i) => ({ text, paragraph: i + 1 }))
    .filter((r) => !candidates || candidates.includes(r.paragraph));
  const evidence = rows.find(
    (r) =>
      r.text.includes("存活率") && /由([\d.]+)%提升至([\d.]+)%/.test(r.text),
  );
  const m = evidence?.text.match(/由([\d.]+)%提升至([\d.]+)%/);
  for (const { text, paragraph } of rows) {
    if (!/存活率|效果很好/.test(text)) continue;
    await new Promise((r) => setTimeout(r, 100));
    const report = (
      quote: string,
      reason: string,
      replacement: string,
      refs: number[],
    ) => {
      if (text.indexOf(quote) !== text.lastIndexOf(quote)) return;
      emit({
        type: "issue",
        issue: {
          paragraph,
          start: text.indexOf(quote),
          quote,
          reason,
          replacement,
          evidence: refs,
          kind: replacement ? "语言" : "冲突",
        },
      });
    };
    if (text.includes("效果很好"))
      report(
        "效果很好",
        "用具体实验结果代替主观评价",
        "在该条件下优于基线",
        [],
      );
    const q = text.includes("存活率") && text.match(/相对提升([\d.]+)%/);
    if (evidence && m && q && paragraph !== evidence.paragraph && +m[1] > 0) {
      const change = +(((+m[2] - +m[1]) / +m[1]) * 100).toFixed(2);
      if (Math.abs(+q[1] - change) > 0.05)
        report(
          q[0],
          "按正文计算相对提升 " + change + "%，请确认两处实验条件一致。",
          "",
          [evidence.paragraph],
        );
    }
  }
  emit({
    type: "done",
    summary: "浏览器模拟仅检查示例中的存活率和措辞，未调用模型。",
  });
};
