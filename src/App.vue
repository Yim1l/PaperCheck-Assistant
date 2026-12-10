<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import ParagraphCard from './ParagraphCard.vue'
import { createCheckFn } from './lib/api'
import { createChecker, type State } from './lib/checker'
import type { Rule } from './lib/types'

const state = reactive<State>({ paragraphs: [], ruleIds: [] })
const checker = createChecker(state, createCheckFn())
const rules = ref<Rule[]>([])
const example = '我们提出了一种调度方法，效果很好。\n\n接下来搞了一组对比实验。\n\n实验结果显 著提升。'
const source = ref(example)
const sourceChanged = ref(false)
const mock = ref(false)
const simulateFailure = ref(false)
const form = reactive({ name: '', description: '' })
const limit = ref(3)
const elapsed = ref('')
const timing = ref(false)
const notice = ref('')
const busy = computed(() => state.paragraphs.some((p) => p.status === 'queued' || p.status === 'checking'))

async function request(url: string, init?: RequestInit) {
  const res = await fetch(url, init)
  if (!res.ok) throw new Error(`请求失败（${res.status}），请确认后台已启动`)
  return res.json()
}

async function guard(action: () => Promise<void>) {
  notice.value = ''
  try { await action() } catch (e) { notice.value = (e as Error).message }
}

onMounted(() => guard(async () => {
  const [loadedRules, mode] = await Promise.all([request('/api/rules'), request('/api/mode')])
  rules.value = loadedRules
  mock.value = mode.mock
  state.ruleIds = rules.value.map((r) => r.id)
  loadDraft()
}))
onUnmounted(checker.rulesChanged)

function loadDraft() {
  checker.load(source.value)
  sourceChanged.value = false
  elapsed.value = ''
}

function editDraft() {
  sourceChanged.value = true
  checker.rulesChanged()
  elapsed.value = ''
}

function editParagraph(id: number, text: string) {
  checker.edit(id, text)
  source.value = state.paragraphs.map((p) => p.text).join('\n\n')
  elapsed.value = ''
}

function acceptIssue(id: number, issueId: string) {
  checker.accept(id, issueId)
  source.value = state.paragraphs.map((p) => p.text).join('\n\n')
  elapsed.value = ''
}

function toggleRule(id: string) {
  state.ruleIds = state.ruleIds.includes(id) ? state.ruleIds.filter((x) => x !== id) : [...state.ruleIds, id]
  checker.rulesChanged()
}

const addRule = () => guard(async () => {
  if (!form.name.trim() || !form.description.trim()) return
  const rule: Rule = await request('/api/rules', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(form),
  })
  rules.value.push(rule)
  toggleRule(rule.id)
  form.name = form.description = ''
})

const removeRule = (id: string) => guard(async () => {
  await request(`/api/rules/${id}`, { method: 'DELETE' })
  rules.value = rules.value.filter((r) => r.id !== id)
  state.ruleIds = state.ruleIds.filter((x) => x !== id)
  checker.rulesChanged()
})

async function checkAll() {
  if (timing.value || busy.value) return
  if (sourceChanged.value || !state.paragraphs.length) loadDraft()
  if (!state.paragraphs.length) return
  checker.setLimit(limit.value)
  elapsed.value = ''
  timing.value = true
  const start = performance.now()
  try {
    await checker.runAll(mock.value && simulateFailure.value)
    if (sourceChanged.value) return
    const failed = state.paragraphs.filter((p) => p.status !== 'done').length
    elapsed.value = `整批耗时 ${((performance.now() - start) / 1000).toFixed(2)} 秒` + (failed ? `（${failed} 段未完成）` : '')
  } finally {
    timing.value = false
  }
}

// 导出定位记录，人工在“是否正确”一列打分
function exportCsv() {
  const cell = (v: unknown) => `"${String(v).replace(/"/g, '""')}"`
  const rows = [['段落', '模型引用', '定位到的原文', '定位阶段', '是否正确']]
  state.paragraphs.forEach((p, n) => {
    // 采纳过建议的段落，旧区间已失效，不导出
    if (p.issues.some((i) => i.state === 'accepted')) return
    for (const i of p.issues) {
      rows.push([String(n + 1), i.quote, i.start === null ? '' : p.text.slice(i.start, i.end!), i.stage, ''])
    }
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\n')]))
  a.download = 'locate-eval.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
</script>

<template>
  <div class="layout">
    <aside>
      <h3>写作规则</h3>
      <div v-for="r in rules" :key="r.id" class="rule">
        <label :title="r.description">
          <input type="checkbox" :checked="state.ruleIds.includes(r.id)" :disabled="timing" @change="toggleRule(r.id)" />
          {{ r.name }}
        </label>
        <button :disabled="timing" @click="removeRule(r.id)">×</button>
      </div>
      <form @submit.prevent="addRule">
        <input v-model="form.name" placeholder="规则名称" />
        <textarea v-model="form.description" placeholder="规则说明" />
        <button :disabled="timing">添加规则</button>
      </form>
    </aside>
    <main>
      <header>
        <h1>论文写作自查助手</h1>
        <span v-if="rules.length" class="mode">{{ mock ? '模拟模式' : '真实模型' }}</span>
      </header>
      <p v-if="notice" class="err">{{ notice }}</p>
      <label for="source">论文原文</label>
      <textarea id="source" v-model="source" rows="6" placeholder="粘贴论文段落，段落之间空一行" @input="editDraft" />
      <div class="bar">
        <button class="primary" :disabled="busy || timing || !source.trim() || !state.ruleIds.length" @click="checkAll">检查全部</button>
        <button v-if="busy" @click="checker.stop()">停止检查</button>
        <label>并发数
          <select v-model.number="limit" :disabled="busy"><option :value="1">1（串行）</option><option :value="3">3</option></select>
        </label>
        <label v-if="mock"><input v-model="simulateFailure" type="checkbox" :disabled="busy"> 模拟一段失败</label>
        <button :disabled="busy || sourceChanged || !state.paragraphs.length" @click="exportCsv">导出最终定位记录</button>
        <span role="status">{{ elapsed }}</span>
      </div>
      <p v-if="sourceChanged">原文已修改，点击「检查全部」重新分段。</p>
      <template v-else>
        <ParagraphCard
          v-for="(p, index) in state.paragraphs" :key="p.id" :number="index + 1"
          :paragraph="p" :rules="rules" :batch-running="timing"
          @run="checker.run(p.id)"
          @edit="(t) => editParagraph(p.id, t)"
          @accept="(i) => acceptIssue(p.id, i)"
          @ignore="(i) => checker.ignore(p.id, i)"
        />
      </template>
    </main>
  </div>
</template>
