import { test } from "node:test";
import assert from "node:assert/strict";
import { review, execute } from "../server/reviewer.mjs";
test("重复引用拒绝，数值变化不提供自动替换", () => {
  const issue = {
    paragraph: 1,
    quote: "15%",
    replacement: "20%",
    reason: "test",
    evidence: [],
    kind: "语言",
  };
  const run = (s) => execute("report", issue, [s], new Set([1]));
  assert.throws(() => run("15% 15%"));
  assert.equal(run("15%").replacement, "");
  assert.throws(() => execute("report", {}, [], new Set()));
});
test("模拟工具调用：错误引用后能补引，结果回传到下一轮", async (t) => {
  const issue = {
    paragraph: 1,
    quote: "不存在",
    replacement: "",
    reason: "待确认",
    evidence: [],
    kind: "待核对",
  };
  const steps = [
    ["read", { paragraph: 1 }],
    ["report", issue],
    ["report", { ...issue, quote: "原文" }],
    ["finish", { summary: "结束" }],
  ];
  let correction = false;
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    const req = JSON.parse(opts.body);
    if (req.messages.at(-1).content.includes("引用不存在")) correction = true;
    const [name, args] = steps.shift();
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: String(steps.length),
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    });
  });
  const events = [];
  assert.equal(
    await review(
      ["原文"],
      "检查",
      (x) => events.push(x),
      new AbortController().signal,
      false,
    ),
    "已读取 1/1 段，记录 1 条意见。",
  );
  assert.ok(correction);
  assert.equal(events.filter((x) => x.type === "issue").length, 1);
});
test("缺失工具参数不能认定为完成", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              { id: "1", function: { name: "report", arguments: "{}" } },
            ],
          },
        },
      ],
    }),
  );
  await assert.rejects(
    review(["x"], "test", () => {}, new AbortController().signal, false),
    /预算/,
  );
});
test("真实回归：正确检出冲突但误报百分点时要求补报", () => {
  const lines = ["摘要提升18.6%", "实验：800节点时存活率由70%提升至80.5%。"];
  const report = (reason) =>
    execute(
      "report",
      {
        paragraph: 1,
        quote: lines[0],
        evidence: [2],
        reason,
        kind: "冲突",
        replacement: "",
      },
      lines,
      new Set([1, 2]),
    );
  assert.throws(() => report("属于百分点差值10个百分点"), /10.5个百分点/);
  assert.equal(report("实际为10.5个百分点").start, 0);
});
test("离线回放复审读取顺序，保留完整证据和每个工具响应", async (t) => {
  const { ids, next, goal } = await import("./sample.mts");
  const lines = ids.map((n) => next[n - 1]);
  const local = (n) => ids.indexOf(n) + 1;
  const batches = [
    [1, 2, 3, 4, 7, 12, 17, 22, 27],
    [5, 21, 23, 11],
    [1, 2, 4, 27],
  ];
  const calls = batches.map((batch) =>
    batch.map((n) => ["read", { paragraph: local(n) }]),
  );
  calls.push(
    [
      [
        "report",
        {
          paragraph: local(1),
          quote: next[0],
          evidence: [local(12)],
          kind: "冲突",
          reason: "相对提升应为15%",
          replacement: "",
        },
      ],
    ],
    [["finish", {}]],
  );
  let before = 0,
    after = 0,
    initial,
    id = 0;
  const originals = new Map(),
    events = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    const { messages } = JSON.parse(options.body);
    initial ??= messages[1];
    const baseline = messages.map((m) =>
      m.role === "user"
        ? initial
        : originals.has(m.tool_call_id)
          ? { ...m, content: originals.get(m.tool_call_id) }
          : m,
    );
    assert.deepEqual(
      messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id),
      messages.flatMap((m) => m.tool_calls?.map((c) => c.id) ?? []),
    );
    before += JSON.stringify(baseline).length;
    after += JSON.stringify(messages).length;
    if (calls.length === 2) {
      for (const n of new Set(batches.flat())) {
        assert.equal(JSON.stringify(messages).split(next[n - 1]).length - 1, 1);
      }
      assert.ok(messages[1].content.includes(next[12]));
    }
    const tool_calls = calls.shift().map(([name, args]) => {
      const key = String(++id);
      if (name === "read")
        originals.set(key, JSON.stringify(lines[args.paragraph - 1]));
      return {
        id: key,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      };
    });
    return Response.json({
      choices: [{ message: { role: "assistant", tool_calls } }],
    });
  });
  let saved;
  const resume = () =>
    review(
      lines,
      goal,
      (e) => events.push(e),
      new AbortController().signal,
      false,
      saved,
      (cp) => {
        if (cp.round === 2) {
          saved = JSON.parse(JSON.stringify(cp));
          throw Error("offline restart");
        }
      },
    );
  await assert.rejects(resume(), /offline restart/);
  await resume();
  assert.equal(
    events.filter((e) => e.type === "step" && e.name === "read").length,
    13,
  );
  assert.deepEqual(events.find((e) => e.type === "issue").issue.evidence, [
    local(12),
  ]);
  assert.ok(after < before);
  t.diagnostic(JSON.stringify({ before, after }));
});

test("清单逐项验收：拒绝提前结束、缺证据和重复项，恢复后保留完成状态", async (t) => {
  const lines = [
    "摘要称只测室内",
    "实验仅在室内进行",
    "摘要称适用所有设备",
    "实验仅测试手机",
    "摘要称跨地区稳定",
  ];
  const goal = "核验：场景\n核验：设备\n核验：地区";
  const check = (item, paragraph, evidence, kind) => [
    "check",
    {
      item,
      paragraph,
      quote: lines[paragraph - 1],
      reason: "依据实验范围",
      evidence,
      kind,
    },
  ];
  const first = check(1, 1, [2], "一致");
  const rounds = [
    lines.map((_, i) => ["read", { paragraph: i + 1 }]),
    [["finish", {}]],
    [check(1, 1, [], "一致")],
    [first],
    [first],
    [check(2, 3, [4], "冲突"), check(3, 5, [], "待核对")],
    [["finish", {}]],
  ];
  const events = [];
  let cp;
  t.mock.method(globalThis, "fetch", async (_, opt) => {
    assert.ok(
      JSON.parse(opt.body).tools.some((t) => t.function.name === "check"),
    );
    const calls = rounds.shift().map(([name, args], i) => ({
      id: rounds.length + "-" + i,
      function: { name, arguments: JSON.stringify(args) },
    }));
    return Response.json({
      choices: [{ message: { role: "assistant", tool_calls: calls } }],
    });
  });
  const run = () =>
    review(
      lines,
      goal,
      (e) => events.push(e),
      new AbortController().signal,
      false,
      cp,
      (c) => {
        if (c.round === 4) {
          cp = structuredClone(c);
          throw Error("restart");
        }
      },
    );
  await assert.rejects(run(), /restart/);
  assert.match(await run(), /已处理 3 项/);
  assert.deepEqual(
    events.filter((e) => e.type === "check").map((e) => e.check.kind),
    ["一致", "冲突", "待核对"],
  );
  assert.equal(events.filter((e) => e.type === "issue").length, 2);
  assert.equal(events.filter((e) => e.type === "warning").length, 3);
});

test("校验层回放：错误引用、未读证据、数字改写与正常对照", () => {
  const lines = [
    "耗时为−3.5％",
    "重复重复",
    "存活率由70%提升至80.5%。",
    "未读段落",
  ];
  const seen = new Set([1, 2, 3]);
  const submit = (patch) =>
    execute(
      "report",
      {
        paragraph: 1,
        quote: lines[0],
        replacement: "耗时为-3.5%",
        kind: "语言",
        reason: "核验",
        evidence: [],
        ...patch,
      },
      lines,
      seen,
    );
  for (const patch of [
    { quote: "不存在" },
    { paragraph: 2, quote: "重复" },
    { paragraph: 5 },
    { evidence: [4] },
    { kind: "冲突" },
    { kind: "冲突", evidence: [1] },
    { kind: "冲突", evidence: [3], reason: "提高10个百分点" },
  ])
    assert.throws(() => submit(patch));
  for (const replacement of ["耗时为3.5％", "耗时为−3.5", "耗时为−4.5％"])
    assert.equal(submit({ replacement }).replacement, "");
  assert.equal(submit({}).replacement, "耗时为-3.5%");
  assert.equal(
    submit({ kind: "冲突", evidence: [3], reason: "提高10.5个百分点" }).kind,
    "冲突",
  );
  assert.equal(submit({ kind: "待核对" }).kind, "待核对");
});

test("区分原文声称的百分点和证据复算结果，拒绝自相矛盾的标签", () => {
  const lines = ["摘要提高5个百分点", "准确率由80%提升至83%"];
  const check = (reason) =>
    execute(
      "report",
      {
        kind: "冲突",
        quote: lines[0],
        paragraph: 1,
        evidence: [2],
        reason,
        replacement: "",
      },
      lines,
      new Set([1, 2]),
    );
  assert.ok(check("摘要写5个百分点，正文实际为3个百分点。"));
  assert.ok(check("实际为3个百分点而非5个百分点。"));
  assert.throws(() => check("实际为5个百分点。"), /绝对变化/);
  assert.throws(() => check("摘要写5个百分点，实际为4个百分点。"), /绝对变化/);
  assert.throws(() => check("两者完全一致，无冲突。"), /矛盾/);
});
test("复查时即使已有其他证据也必须读取改动段", async (t) => {
  const check = [
    "check",
    {
      item: 1,
      paragraph: 1,
      quote: "室外有效",
      kind: "冲突",
      reason: "未测室外",
      evidence: [2],
    },
  ];
  const steps = [
    ["read", { paragraph: 1 }],
    ["read", { paragraph: 2 }],
    check,
    ["read", { paragraph: 3 }],
    check,
    ["finish", {}],
  ];
  let corrected = false;
  t.mock.method(globalThis, "fetch", async (_, o) => {
    corrected ||= JSON.parse(o.body)
      .messages.at(-1)
      .content.includes("请先read关联段：3");
    const [name, args] = steps.shift();
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: String(steps.length),
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    });
  });
  const events = [];
  await review(
    ["室外有效", "室内实验", "仅测室内"],
    "核验：适用范围",
    (e) => events.push(e),
    new AbortController().signal,
    false,
    {},
    () => {},
    { revisit: [{ item: 1, paragraphs: [1, 3], missing: false }] },
  );
  assert.ok(corrected);
  assert.equal(events.filter((e) => e.type === "check").length, 1);
});
test("短文润色单次调用，拒绝虚构原文和数字篡改", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_, o) => {
    calls++;
    const body = JSON.parse(o.body);
    assert.equal(body.tools, undefined);
    const edit = {
      paragraph: 1,
      quote: "效果很好",
      replacement: "效果较好",
      reason: "措辞",
    };
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              edits: [
                edit,
                { ...edit, quote: "不存在" },
                { ...edit, quote: "10%", replacement: "12%" },
              ],
            }),
          },
        },
      ],
    });
  });
  const result = [];
  await review(
    ["提升10%，效果很好"],
    "仅润色语言，保留事实和数值。",
    (e) => result.push(e),
    new AbortController().signal,
    false,
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    result.filter((e) => e.type === "issue").map((e) => e.issue.quote),
    ["效果很好"],
  );
});
test("压缩较早的工具历史，不丢失原文、最近调用或未修正的错误", async () => {
  const { contextWindow } = await import("../server/reviewer.mjs");
  const lines = ["仅限室内", "测试条件"];
  const messages = [{ role: "system" }, { role: "user" }];
  for (let i = 0; i < 6; i++) {
    messages.push(
      {
        role: "assistant",
        content: "历史".repeat(800),
        tool_calls: [
          {
            id: String(i),
            function: { name: "read", arguments: '{"paragraph":1}' },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: String(i),
        content: JSON.stringify(i ? "见首次读取[1]" : lines[0]),
      },
    );
  }
  const args = [
    messages,
    messages[1],
    lines,
    new Set([1]),
    new Set([2]),
    new Set(["1/0/语言"]),
  ];
  const compact = contextWindow(...args, new Set());
  assert.deepEqual(compact.slice(2), messages.slice(-4));
  assert.match(compact[1].content, /仅限室内/);
  assert.match(compact[1].content, /清单序号：\[2\]/);
  assert.deepEqual(contextWindow(...args, new Set(["check"])), messages);
});
test("局部复查仅展示候选目录，允许补查全文，禁止引用未读命中段", async (t) => {
  const lines = ["说明", "仅完成室内测试", "流程", "设备", "已在室外完成验证"];
  const claim = {
    paragraph: 5,
    quote: lines[4],
    reason: "场景冲突",
    evidence: [2],
    kind: "冲突",
    replacement: "",
  };
  const steps = [
    ["finish", {}],
    ["read", { paragraph: 2 }],
    ["search", { keyword: "室外" }],
    ["report", claim],
    ["read", { paragraph: 5 }],
    ["report", claim],
    ["finish", {}],
  ];
  let step = 0;
  t.mock.method(globalThis, "fetch", async (_, options) => {
    const { messages } = JSON.parse(options.body);
    assert.ok(!messages[1].content.includes(lines[4]));
    if (step === 3) assert.match(messages.at(-1).content, /已在室外完成验证/);
    const [name, args] = steps[step++];
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: String(step),
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    });
  });
  const events = [];
  await review(
    lines,
    "检查场景",
    (e) => events.push(e),
    new AbortController().signal,
    false,
    {},
    () => {},
    { partial: true, candidates: [1, 2, 3], changed: [2] },
  );
  assert.equal(events.filter((e) => e.type === "warning").length, 2);
  assert.deepEqual(
    events.filter((e) => e.type === "issue").map((e) => e.issue.paragraph),
    [5],
  );
});
test("候选段与修改段必须使用有效原文编号", async () => {
  const { schema } = await import("../server/tasks.mjs");
  const input = {
    goal: "核验",
    lines: ["甲", "乙"],
    partial: true,
    candidates: [1],
    changed: [1],
  };
  assert.ok(schema.safeParse(input).success);
  for (const patch of [
    { changed: [2] },
    { candidates: [1, 3] },
    { partial: false },
  ])
    assert.ok(!schema.safeParse({ ...input, ...patch }).success);
});
