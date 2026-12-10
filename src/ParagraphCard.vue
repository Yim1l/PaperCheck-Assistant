<script setup lang="ts">
import { computed, ref } from 'vue'
import { toSegments } from './lib/segments'
import type { Paragraph, Rule } from './lib/types'

const props = defineProps<{ paragraph: Paragraph; rules: Rule[]; number: number; batchRunning: boolean }>()
const emit = defineEmits<{ run: []; edit: [text: string]; accept: [id: string]; ignore: [id: string] }>()
const editing = ref(false)
const segments = computed(() => toSegments(props.paragraph.text, props.paragraph.issues))
const status = { idle: '未检查', queued: '排队中', checking: '检查中…', done: '已检查', error: '失败' }
const stateText = { accepted: '已采纳', ignored: '已忽略', recheck: '原文已改，待复查' }
const ruleName = (id: string) => props.rules.find((r) => r.id === id)?.name ?? id
</script>

<template>
  <section class="card">
    <div class="bar">
      <strong>第 {{ number }} 段 · {{ status[paragraph.status] }}</strong>
      <button :disabled="batchRunning" @click="emit('run')">{{ paragraph.status === 'error' ? '重试本段' : '检查本段' }}</button>
      <button @click="editing = !editing">{{ editing ? '完成编辑' : '编辑' }}</button>
    </div>
    <textarea v-if="editing" :value="paragraph.text" rows="4" @input="emit('edit', ($event.target as HTMLTextAreaElement).value)" />
    <p v-else class="text"><template v-for="(s, i) in segments" :key="i"><mark v-if="s.issueId">{{ s.text }}</mark><template v-else>{{ s.text }}</template></template></p>
    <p v-if="paragraph.error" class="err">{{ paragraph.error }}</p>
    <p v-if="paragraph.status === 'done' && !paragraph.issues.length">没有发现问题</p>
    <div v-for="issue in paragraph.issues" :key="issue.id" class="issue">
      <div><strong>{{ ruleName(issue.ruleId) }}</strong>：{{ issue.reason }}</div>
      <div>“{{ issue.quote }}” → “{{ issue.suggestion }}”</div>
      <div v-if="issue.start === null" class="err">{{ issue.note }}，请人工核对</div>
      <div v-if="issue.state">{{ stateText[issue.state] }}</div>
      <div v-else class="bar">
        <button :disabled="batchRunning || paragraph.status !== 'done' || issue.start === null" @click="emit('accept', issue.id)">采纳</button>
        <button @click="emit('ignore', issue.id)">忽略</button>
      </div>
    </div>
  </section>
</template>
