<script setup lang="ts">
/**
 * Import transactions and a balance from a bank's own file (issue #22).
 *
 * Choose a file, say what a CSV's columns mean, check what would be added, and
 * only then write anything. The file is read here in the browser and goes no
 * further; what is sent is the transactions the preview shows.
 */
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import ResponsiveEditor from '@/components/ResponsiveEditor.vue'
import { Button } from '@/components/ui/button'
import { useRunwayData } from '@/composables/useRunwayData'
import { useToday } from '@/composables/useToday'
import {
  type BankFile,
  countOf,
  type ImportPlan,
  importFailureMessage,
  planImport,
} from '@/lib/transaction-import'
import type { Statement } from '~~/domain/import/statement'
import ImportColumnsStep from './ImportColumnsStep.vue'
import ImportFileStep from './ImportFileStep.vue'
import ImportPreviewStep from './ImportPreviewStep.vue'

type Step = 'file' | 'columns' | 'preview' | 'done'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { accounts, readStoredTransactions, importTransactions } = useRunwayData()
const today = useToday()

const step = ref<Step>('file')
const accountId = ref('')
const file = shallowRef<BankFile | null>(null)
const plan = shallowRef<ImportPlan | null>(null)
const addedCount = ref(0)
const busy = ref(false)
const errorMessage = ref<string | null>(null)
const body = useTemplateRef<HTMLElement>('body')

const account = computed(() => accounts.value.find(({ id }) => id === accountId.value) ?? null)

const RESULT_ID = 'import-result'

const TITLES: Record<Step, string> = {
  file: 'Import transactions',
  columns: 'Match the columns',
  preview: 'Check before importing',
  done: 'Import finished',
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    step.value = 'file'
    accountId.value = accounts.value[0]?.id ?? ''
    file.value = null
    plan.value = null
    errorMessage.value = null
  },
  { immediate: true },
)

/** The button that was pressed is gone with its step, so focus needs somewhere to go. */
async function goTo(next: Step): Promise<void> {
  errorMessage.value = null
  step.value = next
  await nextTick()
  // Focusing would scroll the body to the top edge and hide the title above it.
  body.value?.focus({ preventScroll: true })
  body.value?.closest('[role=dialog]')?.scrollTo({ top: 0 })
}

async function preview(statement: Statement): Promise<void> {
  const target = account.value
  if (!target) return
  busy.value = true
  errorMessage.value = null
  try {
    const stored = await readStoredTransactions(target.id, {
      from: statement.coversFrom,
      to: statement.coversTo,
    })
    plan.value = planImport(statement, { account: target, stored, today: today.value })
    await goTo('preview')
  } catch {
    errorMessage.value =
      'Could not check this file against your account. Check your connection and try again.'
  } finally {
    busy.value = false
  }
}

async function onFile(chosen: BankFile, statement: Statement | null): Promise<void> {
  file.value = chosen
  if (statement) await preview(statement)
  else await goTo('columns')
}

async function onImport(statement: Statement): Promise<void> {
  busy.value = true
  errorMessage.value = null
  try {
    addedCount.value = await importTransactions(accountId.value, statement)
    await goTo('done')
  } catch (err) {
    errorMessage.value = importFailureMessage(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <ResponsiveEditor
    :open="props.open"
    :title="TITLES[step]"
    @update:open="(value) => emit('update:open', value)"
  >
    <!-- Named and described so that focus landing here reads out the new step,
         and on the last one the result. -->
    <div
      ref="body"
      role="group"
      tabindex="-1"
      :aria-label="TITLES[step]"
      :aria-describedby="step === 'done' ? RESULT_ID : undefined"
      class="flex min-w-0 flex-col gap-4 outline-none"
    >
      <ImportFileStep
        v-if="step === 'file'"
        v-model:account-id="accountId"
        :accounts="accounts"
        :busy="busy"
        @cancel="emit('update:open', false)"
        @chosen="onFile"
      />
      <ImportColumnsStep
        v-else-if="step === 'columns' && file?.kind === 'csv'"
        :table="file.table"
        :busy="busy"
        @back="goTo('file')"
        @mapped="preview"
      />
      <ImportPreviewStep
        v-else-if="step === 'preview' && plan && account"
        :plan="plan"
        :account="account"
        :busy="busy"
        @back="goTo(file?.kind === 'csv' ? 'columns' : 'file')"
        @import="onImport"
      />
      <template v-else-if="step === 'done'">
        <p :id="RESULT_ID" class="text-sm">
          Added {{ countOf(addedCount, 'transaction') }} to {{ account?.name }}. Your forecast
          already uses {{ addedCount === 1 ? 'it' : 'them' }}.
        </p>
        <div class="flex justify-end">
          <Button type="button" @click="emit('update:open', false)">Done</Button>
        </div>
      </template>

      <p v-if="errorMessage" role="alert" class="text-sm text-destructive">{{ errorMessage }}</p>
    </div>
  </ResponsiveEditor>
</template>
