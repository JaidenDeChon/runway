<script setup lang="ts">
/**
 * The recurring-item form — one body, mounted into a Sheet or a Dialog by
 * `ResponsiveEditor`. Mirrors `AccountEditor`'s shape and its deliberate
 * deviations from the export:
 *
 * - **Save is disabled while the name is blank**, rather than the export's
 *   silent no-op.
 * - **Delete asks first.** The spec leaves this an open question ("no
 *   confirmation and no undo" vs. a confirm step); `AccountEditor` already
 *   answered it for this app, so the same inline confirm is used here rather
 *   than inventing a second answer to the same question.
 * - **An ends-on control**, which the design never drew (spec.md open
 *   question 11: "Cadence has no end date, no skip, and no 'last
 *   occurrence'") but issue #8 requires as a first-class verb — ending a rule
 *   stops future occurrences without erasing past ones.
 * - **Day pickers and a starts-on control** (issue #61), which the design also
 *   never drew. The domain, `recurring_rules` and the cadence engine have
 *   always supported `daysOfMonth`, `daysOfWeek` and `startsOn`; without
 *   these controls a semi-monthly paycheck (the 1st and the 15th) could not
 *   be built at all. They reuse the installed ToggleGroup, Checkbox and date
 *   Input, and starts-on copies ends-on's checkbox-and-date idiom.
 *
 * Every write is async and can fail — a dropped connection, an expired
 * session — so `saving`/`deleting` disable the buttons and a failure renders
 * inline rather than closing the editor out from under whatever the user typed.
 */
import { computed, reactive, ref, watch } from 'vue'
import MoneyInput from '@/components/MoneyInput.vue'
import ResponsiveEditor from '@/components/ResponsiveEditor.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useRunwayData } from '@/composables/useRunwayData'
import { useToday } from '@/composables/useToday'
import { formatCadence } from '@/lib/format'
import {
  buildRecurringItemDraft,
  DAY_OF_MONTH_OPTIONS,
  dateProblem,
  daySetHint,
  daySetKind,
  isRecurringItemFormValid,
  type RecurringItemForm,
  seedRecurringItemForm,
  toDayNumbers,
  WEEKDAY_OPTIONS,
} from '@/lib/recurring-item-form'
import { SEGMENTED_SEGMENT, SEGMENTED_TRACK } from '@/lib/segmented-control'
import { cn } from '@/lib/utils'
import type { IsoDate } from '~~/domain/dates'
import type { Cadence, RecurringItem, RecurringKind } from '~~/domain/types'
import { CADENCES } from '~~/domain/types'

const props = defineProps<{ open: boolean; item: RecurringItem | null }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { accounts, saveRecurringItem, removeRecurringItem } = useRunwayData()
const today = useToday()

const isEditing = computed(() => props.item !== null)
const confirmingDelete = ref(false)
const saving = ref(false)
const deleting = ref(false)
const errorMessage = ref<string | null>(null)

// Seeding, validation and the save payload all live in
// `app/lib/recurring-item-form.ts`, where they are under unit test. In
// particular `buildRecurringItemDraft` is what keeps an untouched save from
// changing a stored day set, start date or anchor.
const form = reactive<RecurringItemForm>(
  seedRecurringItemForm(null, { today: today.value, firstAccountId: '' }).form,
)

// The date the field was seeded with, so the draft can tell "left untouched"
// apart from "re-typed the same date". See `buildRecurringItemDraft`.
const seededNextOccurrence = ref<IsoDate | null>(null)

watch(
  () => [props.open, props.item] as const,
  ([open, item]) => {
    if (!open) return
    confirmingDelete.value = false
    errorMessage.value = null
    const seeded = seedRecurringItemForm(item, {
      today: today.value,
      firstAccountId: accounts.value[0]?.id ?? '',
    })
    seededNextOccurrence.value = seeded.seededNextOccurrence
    Object.assign(form, seeded.form)
  },
  { immediate: true },
)

const isValid = computed(() => isRecurringItemFormValid(form))
const formDateProblem = computed(() => dateProblem(form))
const namePlaceholder = computed(() =>
  form.type === 'bill' ? 'e.g. Electric & water' : 'e.g. Paycheck',
)
// Which picker shows follows the cadence: day-of-month for monthly, weekdays
// for weekly and biweekly, neither for annual. A hidden picker keeps its
// selection while the editor is open, like the Bill/Income tabs keep typed
// values, but only the visible one is ever saved.
const dayPicker = computed(() => daySetKind(form.cadence))
const dayHint = computed(() => daySetHint(form))

// A picked day fills with `--primary`, so selection reads at a glance in both
// themes rather than relying on the toggle's default `--muted` tint, which is
// close to the unpicked outline. Both `aria-pressed:` and `data-[state=on]:`
// are overridden because the shadcn toggle styles both, and tailwind-merge
// only drops a class when the replacement carries the same variant.
const DAY_TOGGLE = [
  'h-9 min-w-0 rounded-md px-0',
  'aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground',
  'aria-pressed:hover:bg-primary/90 aria-pressed:hover:text-primary-foreground',
  'data-[state=on]:bg-primary',
].join(' ')

async function onSave(): Promise<void> {
  if (!isValid.value) return
  saving.value = true
  errorMessage.value = null
  try {
    await saveRecurringItem(
      buildRecurringItemDraft(form, props.item, seededNextOccurrence.value, today.value),
      today.value,
    )
    emit('update:open', false)
  } catch (err) {
    // The account picker is already disabled while editing (see the
    // template), so this path is defence in depth — the database itself
    // rejects reassigning a live rule's account while it has occurrences
    // (docs/database/schema.md, "Why the rule FK carries account_id"), and
    // useRunwayData.ts's saveRecurringItem distinguishes that from a
    // generic failure so this is never blamed on the connection.
    errorMessage.value =
      err instanceof Error && err.message === 'save-failed-account-in-use'
        ? "Can't be moved to another account. End this item and add it on the other account instead."
        : 'Could not save this item. Check your connection and try again.'
  } finally {
    saving.value = false
  }
}

async function onDelete(): Promise<void> {
  if (!props.item) return
  deleting.value = true
  errorMessage.value = null
  try {
    await removeRecurringItem(props.item.id)
    emit('update:open', false)
  } catch {
    errorMessage.value = 'Could not delete this item. Check your connection and try again.'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <ResponsiveEditor
    :open="props.open"
    :title="isEditing ? 'Edit recurring item' : 'Add recurring item'"
    @update:open="(value) => emit('update:open', value)"
  >
    <form class="flex flex-col gap-4" @submit.prevent="onSave">
      <Tabs
        :model-value="form.type"
        @update:model-value="(value) => value && (form.type = value as RecurringKind)"
      >
        <TabsList :class="cn(SEGMENTED_TRACK, 'h-11 w-full')">
          <TabsTrigger value="bill" :class="cn(SEGMENTED_SEGMENT, 'flex-1')">Bill</TabsTrigger>
          <TabsTrigger value="income" :class="cn(SEGMENTED_SEGMENT, 'flex-1')">Income</TabsTrigger>
        </TabsList>
      </Tabs>

      <div class="flex flex-col gap-2">
        <Label for="recurring-name">Name</Label>
        <Input
          id="recurring-name"
          v-model="form.name"
          :placeholder="namePlaceholder"
          autocomplete="off"
        />
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="recurring-cadence">Cadence</Label>
          <Select
            :model-value="form.cadence"
            @update:model-value="(value) => value && (form.cadence = value as Cadence)"
          >
            <SelectTrigger id="recurring-cadence" class="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="cadence in CADENCES" :key="cadence" :value="cadence">
                {{ formatCadence(cadence) }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="recurring-account">Account</Label>
          <Select
            :model-value="form.accountId"
            :disabled="isEditing || accounts.length === 0"
            @update:model-value="(value) => value && (form.accountId = value as string)"
          >
            <SelectTrigger id="recurring-account" class="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="account in accounts" :key="account.id" :value="account.id">
                {{ account.name }}
              </SelectItem>
            </SelectContent>
          </Select>
          <p v-if="accounts.length === 0" class="text-xs text-muted-foreground">
            No accounts yet —
            <NuxtLink to="/accounts" class="underline underline-offset-2">add one first</NuxtLink>.
          </p>
          <!-- occurrences_rule_fk (docs/database/schema.md, "Why the rule FK
               carries account_id") rejects reassigning a live rule's account
               while it has occurrences, and regeneration means every saved
               rule has some from its first save onward. Moving an item is a
               rule split, the same shape as apply-to-future — not an
               in-place edit — so the control is disabled rather than offering
               an action the data model has always forbidden. -->
          <p v-else-if="isEditing" class="text-xs text-muted-foreground">
            Can't be moved to another account. End this item and add it on the
            other account instead.
          </p>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="recurring-amount">Amount</Label>
          <MoneyInput id="recurring-amount" v-model="form.amount" aria-label="Amount" />
        </div>
        <div class="flex min-w-0 flex-col gap-2">
          <Label for="recurring-next-occurrence">Next occurrence</Label>
          <Input id="recurring-next-occurrence" v-model="form.nextOccurrence" type="date" class="font-mono" />
        </div>
      </div>

      <!-- One picker per cadence, never both: recurring_rules rejects
           days_of_month on a non-monthly rule and days_of_week on a
           non-weekly one. Toggle buttons rather than checkboxes because the
           group is one tab stop with arrow keys inside it, which keeps 32
           day buttons from becoming 32 tab stops. -->
      <div v-if="dayPicker === 'month'" class="flex flex-col gap-2">
        <span id="recurring-days-of-month-label" class="text-sm leading-none font-medium">
          Days of the month
        </span>
        <ToggleGroup
          type="multiple"
          variant="outline"
          :spacing="1"
          class="grid w-full grid-cols-7"
          :model-value="form.daysOfMonth"
          aria-labelledby="recurring-days-of-month-label"
          aria-describedby="recurring-days-help"
          @update:model-value="(value) => (form.daysOfMonth = toDayNumbers(value))"
        >
          <ToggleGroupItem
            v-for="option in DAY_OF_MONTH_OPTIONS"
            :key="option.value"
            :value="option.value"
            :aria-label="option.name"
            :class="cn(DAY_TOGGLE, option.value < 0 && 'col-span-4')"
          >
            {{ option.label }}
          </ToggleGroupItem>
        </ToggleGroup>
        <p id="recurring-days-help" class="text-xs text-muted-foreground">{{ dayHint }}</p>
      </div>

      <div v-else-if="dayPicker === 'week'" class="flex flex-col gap-2">
        <span id="recurring-days-of-week-label" class="text-sm leading-none font-medium">
          Days of the week
        </span>
        <ToggleGroup
          type="multiple"
          variant="outline"
          :spacing="1"
          class="grid w-full grid-cols-7"
          :model-value="form.daysOfWeek"
          aria-labelledby="recurring-days-of-week-label"
          aria-describedby="recurring-days-help"
          @update:model-value="(value) => (form.daysOfWeek = toDayNumbers(value))"
        >
          <ToggleGroupItem
            v-for="option in WEEKDAY_OPTIONS"
            :key="option.value"
            :value="option.value"
            :aria-label="option.name"
            :class="DAY_TOGGLE"
          >
            {{ option.label }}
          </ToggleGroupItem>
        </ToggleGroup>
        <p id="recurring-days-help" class="text-xs text-muted-foreground">{{ dayHint }}</p>
      </div>

      <div v-if="form.type === 'bill'" class="flex items-start gap-3">
        <Checkbox
          id="recurring-variable"
          :model-value="form.isVariable"
          aria-describedby="recurring-variable-help"
          @update:model-value="(value) => (form.isVariable = value === true)"
        />
        <div class="grid gap-1">
          <Label for="recurring-variable" class="leading-snug">Amount varies each cycle</Label>
          <p id="recurring-variable-help" class="text-xs text-muted-foreground">
            Shows as an estimate, like a utility bill. Update it as real amounts come in.
          </p>
        </div>
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-start gap-3">
          <Checkbox
            id="recurring-has-start"
            :model-value="form.hasStartsOn"
            aria-describedby="recurring-has-start-help"
            @update:model-value="(value) => (form.hasStartsOn = value === true)"
          />
          <Label for="recurring-has-start" class="leading-snug">This rule starts on a date</Label>
        </div>
        <div v-if="form.hasStartsOn" class="flex flex-col gap-2 pl-7">
          <Label for="recurring-starts-on">Start date</Label>
          <Input id="recurring-starts-on" v-model="form.startsOn" type="date" class="w-full font-mono" />
        </div>
        <p id="recurring-has-start-help" class="pl-7 text-xs text-muted-foreground">
          Nothing is projected before this date.
        </p>
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-start gap-3">
          <Checkbox
            id="recurring-has-end"
            :model-value="form.hasEndsOn"
            aria-describedby="recurring-has-end-help"
            @update:model-value="(value) => (form.hasEndsOn = value === true)"
          />
          <Label for="recurring-has-end" class="leading-snug">This rule ends on a date</Label>
        </div>
        <div v-if="form.hasEndsOn" class="flex flex-col gap-2 pl-7">
          <Label for="recurring-ends-on">Last occurrence</Label>
          <Input id="recurring-ends-on" v-model="form.endsOn" type="date" class="w-full font-mono" />
        </div>
        <p id="recurring-has-end-help" class="pl-7 text-xs text-muted-foreground">
          Past occurrences stay. Nothing new is projected after this date.
        </p>
      </div>

      <div v-if="confirmingDelete" role="alertdialog" class="rounded-md border border-destructive/30 bg-destructive/10 p-3">
        <p class="text-sm font-medium">Delete {{ props.item?.name }}?</p>
        <p class="mt-1 text-xs text-muted-foreground">This removes it from every future projection. This can't be undone.</p>
        <div class="mt-3 flex gap-2">
          <Button type="button" variant="destructive" size="sm" :disabled="deleting" @click="onDelete">
            Delete
          </Button>
          <Button type="button" variant="ghost" size="sm" :disabled="deleting" @click="confirmingDelete = false">
            Keep it
          </Button>
        </div>
      </div>

      <!-- Why Save is disabled, when the reason is a date. A blank name or
           amount stays silent, as before; a date clash can sit below the
           fold, so it is named. Polite rather than an alert: it updates on
           every keystroke in a date field. -->
      <p v-if="formDateProblem" aria-live="polite" class="text-sm text-destructive">
        {{ formDateProblem }}
      </p>

      <p v-if="errorMessage" role="alert" class="text-sm text-destructive">{{ errorMessage }}</p>

      <div class="flex items-center justify-between gap-2 pt-1">
        <Button
          v-if="isEditing"
          type="button"
          variant="ghost"
          class="text-destructive hover:text-destructive"
          :disabled="saving"
          @click="confirmingDelete = true"
        >
          Delete
        </Button>
        <span v-else />

        <div class="flex gap-2">
          <Button type="button" variant="outline" @click="emit('update:open', false)">Cancel</Button>
          <Button type="submit" :disabled="!isValid || saving">
            {{ isEditing ? 'Save changes' : 'Add recurring item' }}
          </Button>
        </div>
      </div>
    </form>
  </ResponsiveEditor>
</template>
