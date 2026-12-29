<script setup lang="ts">
/** The last step before anything is written: what will be added, and what won't. */
import { computed, nextTick, reactive, ref, useTemplateRef } from 'vue'
import MoneyText from '@/components/MoneyText.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { formatDateLong } from '@/lib/format'
import {
  changesAnything,
  chosenStatement,
  countOf,
  type ImportPlan,
} from '@/lib/transaction-import'
import type { ImportStatus } from '~~/domain/import/duplicates'
import type { Statement } from '~~/domain/import/statement'
import type { Account } from '~~/domain/types'
import ImportTransactionRow from './ImportTransactionRow.vue'

const props = defineProps<{ plan: ImportPlan; account: Account; busy: boolean }>()
const emit = defineEmits<{ back: []; import: [statement: Statement] }>()

/** Enough to recognise the file by. The rest are one press away. */
const ROWS_SHOWN_FIRST = 6

const setBalance = ref(true)
const showsAll = ref(false)
const list = useTemplateRef<HTMLElement>('list')
const addAnyway = reactive(new Set<string>())

const withStatus = (status: ImportStatus) =>
  props.plan.candidates
    .filter((candidate) => candidate.status === status)
    .map(({ transaction }) => transaction)

const fresh = computed(() => withStatus('new'))
const unsure = computed(() => withStatus('possible-duplicate'))
const alreadyHere = computed(() => withStatus('already-imported').length)
const shown = computed(() =>
  showsAll.value ? fresh.value : fresh.value.slice(0, ROWS_SHOWN_FIRST),
)

const chosen = computed(() =>
  chosenStatement(props.plan, { addAnyway, setBalance: setBalance.value }),
)
const canImport = computed(() => changesAnything(props.plan, chosen.value))

const period = computed(() => {
  const { coversFrom, coversTo } = props.plan.statement
  return coversFrom === coversTo
    ? formatDateLong(coversFrom)
    : `${formatDateLong(coversFrom)} to ${formatDateLong(coversTo)}`
})

/** The button goes with the short list, so focus moves to the long one. */
async function showAll(): Promise<void> {
  showsAll.value = true
  await nextTick()
  list.value?.focus({ preventScroll: true })
}

function toggle(sourceKey: string, isTicked: boolean): void {
  if (isTicked) addAnyway.add(sourceKey)
  else addAnyway.delete(sourceKey)
}
</script>

<template>
  <form class="flex min-w-0 flex-col gap-4" @submit.prevent="emit('import', chosen)">
    <div class="flex flex-col gap-1">
      <p class="text-sm font-medium">
        {{ countOf(fresh.length, 'new transaction') }} for {{ props.account.name }}
      </p>
      <p class="text-xs text-muted-foreground">
        {{ period }}. For these days your forecast will use what happened instead of the bills and
        daily spending it expected.
      </p>
    </div>

    <div v-if="fresh.length > 0" class="rounded-md border">
      <ul
        ref="list"
        tabindex="-1"
        :aria-label="countOf(shown.length, 'new transaction')"
        class="flex flex-col divide-y outline-none"
      >
        <li v-for="transaction in shown" :key="transaction.sourceKey" class="px-3 py-2">
          <ImportTransactionRow :transaction="transaction" />
        </li>
      </ul>
      <div v-if="fresh.length > ROWS_SHOWN_FIRST && !showsAll" class="border-t p-1.5">
        <Button type="button" variant="ghost" size="sm" class="w-full" @click="showAll">
          Show all {{ fresh.length.toLocaleString('en-US') }}
        </Button>
      </div>
    </div>

    <fieldset v-if="unsure.length > 0" class="flex min-w-0 flex-col gap-3 rounded-md border p-3">
      <legend class="px-1 text-sm font-medium">
        {{ countOf(unsure.length, 'possible duplicate') }}
      </legend>
      <p class="text-xs text-muted-foreground">
        {{ props.account.name }} already has a transaction with the same day and amount. Tick any
        that really are separate.
      </p>
      <div v-for="transaction in unsure" :key="transaction.sourceKey" class="flex items-center gap-3">
        <Checkbox
          :id="`import-add-${transaction.sourceKey}`"
          :model-value="addAnyway.has(transaction.sourceKey)"
          @update:model-value="(value) => toggle(transaction.sourceKey, value === true)"
        />
        <Label :for="`import-add-${transaction.sourceKey}`" class="block min-w-0 flex-1 font-normal">
          <ImportTransactionRow :transaction="transaction" />
        </Label>
      </div>
    </fieldset>

    <ul class="flex flex-col gap-1 text-sm text-muted-foreground empty:hidden">
      <li v-if="alreadyHere > 0">
        {{ countOf(alreadyHere, 'transaction') }} already here, skipped
      </li>
      <li v-if="props.plan.futureCount > 0">
        {{ countOf(props.plan.futureCount, 'transaction') }} dated after today, left out
      </li>
    </ul>

    <div v-if="props.plan.balance" class="flex items-start gap-3">
      <Checkbox
        id="import-set-balance"
        :model-value="setBalance"
        @update:model-value="(value) => (setBalance = value === true)"
      />
      <Label for="import-set-balance" class="block leading-snug">
        Set {{ props.account.name }}'s balance to
        <MoneyText :amount="props.plan.balance.amount" cents />
        as of {{ formatDateLong(props.plan.balance.asOf) }}
      </Label>
    </div>
    <p v-else class="text-xs text-muted-foreground">
      This file has no newer balance than the one you have, so {{ props.account.name }} stays at
      <MoneyText :amount="props.account.balance" size="sm" cents /> as of
      {{ formatDateLong(props.account.balanceAsOf) }}.
    </p>

    <p v-if="!canImport" class="text-sm text-muted-foreground">
      Everything in this file is already here.
    </p>

    <div class="flex justify-end gap-2 pt-1">
      <Button type="button" variant="outline" :disabled="props.busy" @click="emit('back')">
        Back
      </Button>
      <Button type="submit" :disabled="!canImport || props.busy">Import</Button>
    </div>
  </form>
</template>
