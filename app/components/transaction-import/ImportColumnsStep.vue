<script setup lang="ts">
/**
 * Step two, for a CSV: which column is which.
 *
 * Starts from a guess, and shows the first rows as they would be read, because
 * a wrong column or a flipped sign is obvious there and nowhere else.
 */
import { computed, reactive, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { countOf } from '@/lib/transaction-import'
import type { AmountColumns, CsvMapping, CsvTable } from '~~/domain/import/csv'
import { guessMapping, readCsv } from '~~/domain/import/csv'
import type { Statement } from '~~/domain/import/statement'
import { type DateOrder, guessDateOrder } from '~~/domain/import/values'
import ImportSelect from './ImportSelect.vue'
import ImportTransactionRow from './ImportTransactionRow.vue'

const props = defineProps<{ table: CsvTable; busy: boolean }>()
const emit = defineEmits<{ back: []; mapped: [statement: Statement] }>()

const SAMPLE_ROWS = 3
const LISTED_PROBLEMS = 5

const guess = guessMapping(props.table)
const guessedAmount = guess.amount
const form = reactive({
  date: guess.dateColumn,
  dateOrder: guess.dateOrder,
  description: guess.descriptionColumn,
  amountKind: guessedAmount.kind,
  amount: guessedAmount.kind === 'single' ? guessedAmount.column : guessedAmount.outColumn,
  outIsPositive: false,
  out: guessedAmount.kind === 'split' ? guessedAmount.outColumn : guess.dateColumn,
  in: guessedAmount.kind === 'split' ? guessedAmount.inColumn : guess.dateColumn,
})
const leaveOutProblems = ref(false)

const columns = computed(() =>
  props.table.header.map((name, index) => ({ value: index, label: name || `Column ${index + 1}` })),
)

const AMOUNT_KINDS: readonly { value: AmountColumns['kind']; label: string }[] = [
  { value: 'single', label: 'One amount column' },
  { value: 'split', label: 'Money out and money in separately' },
]
const DATE_ORDERS: readonly { value: DateOrder; label: string }[] = [
  { value: 'month-first', label: 'Month first, 12/31/2026' },
  { value: 'day-first', label: 'Day first, 31/12/2026' },
]

// Asked only when the dates themselves can't settle it, as when every day is
// the 12th or earlier.
const isDateOrderUnclear = computed(
  () => !guessDateOrder(props.table.rows.map(({ cells }) => cells[form.date] ?? '')).isCertain,
)

function onDateColumn(column: number): void {
  form.date = column
  form.dateOrder = guessDateOrder(props.table.rows.map(({ cells }) => cells[column] ?? '')).order
}

const mapping = computed<CsvMapping>(() => ({
  dateColumn: form.date,
  dateOrder: form.dateOrder,
  descriptionColumn: form.description,
  amount:
    form.amountKind === 'single'
      ? { kind: 'single', column: form.amount, outIsPositive: form.outIsPositive }
      : { kind: 'split', outColumn: form.out, inColumn: form.in },
  balanceColumn: guess.balanceColumn,
}))

const reading = computed(() => readCsv(props.table, mapping.value))
const problems = computed(() => reading.value.problems)
const sample = computed(() => reading.value.statement?.transactions.slice(0, SAMPLE_ROWS) ?? [])
/** Said aloud as the choices change, since the rows below change out of sight. */
const outcome = computed(() => {
  const readable = countOf(reading.value.statement?.transactions.length ?? 0, 'row')
  return `${readable} can be read, ${problems.value.length} can't.`
})
const canContinue = computed(
  () => reading.value.statement !== null && (problems.value.length === 0 || leaveOutProblems.value),
)

function onContinue(): void {
  if (canContinue.value && reading.value.statement) emit('mapped', reading.value.statement)
}
</script>

<template>
  <form class="flex min-w-0 flex-col gap-4" @submit.prevent="onContinue">
    <ImportSelect
      id="import-date"
      label="Date"
      :options="columns"
      :model-value="form.date"
      @update:model-value="onDateColumn"
    />
    <ImportSelect
      v-if="isDateOrderUnclear"
      id="import-date-order"
      v-model="form.dateOrder"
      label="How dates are written"
      :options="DATE_ORDERS"
    />
    <ImportSelect
      id="import-description"
      v-model="form.description"
      label="Description"
      :options="columns"
    />
    <ImportSelect
      id="import-amount-kind"
      v-model="form.amountKind"
      label="How amounts are listed"
      :options="AMOUNT_KINDS"
    />

    <template v-if="form.amountKind === 'single'">
      <ImportSelect id="import-amount" v-model="form.amount" label="Amount" :options="columns" />
      <div class="flex items-start gap-3">
        <Checkbox
          id="import-out-is-positive"
          :model-value="form.outIsPositive"
          @update:model-value="(value) => (form.outIsPositive = value === true)"
        />
        <Label for="import-out-is-positive" class="leading-snug">
          Money I spent is listed as a positive amount
        </Label>
      </div>
    </template>
    <div v-else class="grid grid-cols-2 gap-3">
      <ImportSelect id="import-out" v-model="form.out" label="Money out" :options="columns" />
      <ImportSelect id="import-in" v-model="form.in" label="Money in" :options="columns" />
    </div>

    <p class="sr-only" aria-live="polite">{{ outcome }}</p>
    <section aria-labelledby="import-sample" class="rounded-md border p-3">
      <h3 id="import-sample" class="text-sm font-medium">How the first rows read</h3>
      <ul v-if="sample.length > 0" class="mt-2 flex flex-col gap-2">
        <li v-for="transaction in sample" :key="transaction.sourceKey">
          <ImportTransactionRow :transaction="transaction" />
        </li>
      </ul>
      <p v-else class="mt-1 text-sm text-muted-foreground">
        No row can be read with these columns. Try a different date or amount column.
      </p>
    </section>

    <section v-if="problems.length > 0 && sample.length > 0" class="flex flex-col gap-2">
      <h3 class="text-sm font-medium text-destructive">
        {{ countOf(problems.length, 'row') }} can't be read
      </h3>
      <ul class="flex flex-col gap-1 text-sm text-muted-foreground">
        <li v-for="problem in problems.slice(0, LISTED_PROBLEMS)" :key="problem.line" class="break-words">
          Line {{ problem.line }} {{ problem.reason }}
        </li>
        <li v-if="problems.length > LISTED_PROBLEMS">
          and {{ problems.length - LISTED_PROBLEMS }} more
        </li>
      </ul>
      <div class="flex items-start gap-3">
        <Checkbox
          id="import-leave-out"
          :model-value="leaveOutProblems"
          @update:model-value="(value) => (leaveOutProblems = value === true)"
        />
        <Label for="import-leave-out" class="leading-snug">Import the other rows</Label>
      </div>
    </section>

    <div class="flex justify-end gap-2 pt-1">
      <Button type="button" variant="outline" :disabled="props.busy" @click="emit('back')">
        Back
      </Button>
      <Button type="submit" :disabled="!canContinue || props.busy">Continue</Button>
    </div>
  </form>
</template>
