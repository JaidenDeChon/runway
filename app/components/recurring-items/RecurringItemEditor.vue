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
 * - **Moving to another account is a step, not a field** (issue #69). The
 *   Account control stays read-only on an existing item, because a move is a
 *   rule split with a date of its own; `RecurringItemMove` asks for both.
 *
 * Every write is async and can fail — a dropped connection, an expired
 * session — so `saving`/`deleting` disable the buttons and a failure renders
 * inline rather than closing the editor out from under whatever the user typed.
 */
import { ArrowRightLeft } from '@lucide/vue'
import { computed, nextTick, reactive, ref, watch } from 'vue'
import MoneyInput from '@/components/MoneyInput.vue'
import ResponsiveEditor from '@/components/ResponsiveEditor.vue'
import RecurringItemMove from '@/components/recurring-items/RecurringItemMove.vue'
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
  isRecurringItemFormDirty,
  isRecurringItemFormValid,
  type RecurringItemForm,
  seedRecurringItemForm,
  toDayNumbers,
  WEEKDAY_OPTIONS,
} from '@/lib/recurring-item-form'
import { MOVE_IDS, moveDestinations } from '@/lib/recurring-item-move'
import { SEGMENTED_SEGMENT, SEGMENTED_TRACK } from '@/lib/segmented-control'
import { cn } from '@/lib/utils'
import { nextOccurrenceOnOrAfter } from '~~/domain/cadence'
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
// The form as it opened, so a move can tell whether it would drop typed edits.
const seededForm = ref<RecurringItemForm | null>(null)

const moving = ref(false)

watch(
  () => [props.open, props.item] as const,
  ([open, item]) => {
    if (!open) return
    confirmingDelete.value = false
    moving.value = false
    errorMessage.value = null
    const seeded = seedRecurringItemForm(item, {
      today: today.value,
      firstAccountId: accounts.value[0]?.id ?? '',
    })
    seededNextOccurrence.value = seeded.seededNextOccurrence
    seededForm.value = seeded.form
    // Copied arrays: the form is edited in place, and the seed must not follow it.
    Object.assign(form, structuredClone(seeded.form))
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
  'h-11 min-w-0 rounded-md px-0 lg:h-9',
  'aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground',
  'aria-pressed:hover:bg-primary/90 aria-pressed:hover:text-primary-foreground',
  'data-[state=on]:bg-primary',
].join(' ')

const title = computed(() => {
  if (moving.value) return `Move ${props.item?.name}`
  return isEditing.value ? 'Edit recurring item' : 'Add recurring item'
})

/** Why an existing item can't be moved right now, or `null` when it can. */
const moveBlocker = computed(() => {
  if (!props.item) return null
  if (moveDestinations(props.item, accounts.value).length === 0) {
    return 'Add another account to be able to move this item.'
  }
  if (nextOccurrenceOnOrAfter(props.item, today.value) === null) {
    return 'This item has ended, so there is nothing left to move.'
  }
  if (seededForm.value && isRecurringItemFormDirty(form, seededForm.value)) {
    return 'Save your changes before moving this item.'
  }
  return null
})

/** Swaps the editor's step and puts focus where the new step starts, since the pressed button is gone. */
async function setMoving(value: boolean): Promise<void> {
  moving.value = value
  await nextTick()
  document.getElementById(value ? MOVE_IDS.account : MOVE_IDS.button)?.focus()
}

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
    // Defence in depth: the Account picker is read-only while editing, so
    // nothing here should reassign a live rule's account. If something does,
    // the database rejects it, and that is not a connection problem.
    errorMessage.value =
      err instanceof Error && err.message === 'save-failed-account-in-use'
        ? 'Use "Move to another account" to change the account.'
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
    :title="title"
    @update:open="(value) => emit('update:open', value)"
  >
    <RecurringItemMove
      v-if="moving && props.item"
      :item="props.item"
      @back="setMoving(false)"
      @moved="emit('update:open', false)"
    />
    <form v-else class="flex flex-col gap-4" @submit.prevent="onSave">
      <Tabs
        :model-value="form.type"
        @update:model-value="(value) => value && (form.type = value as RecurringKind)"
      >
        <TabsList :class="cn(SEGMENTED_TRACK, 'w-full')">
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
        </div>
      </div>

      <!-- Read-only above and an explicit action here: a live rule's account
           can't be edited in place (docs/database/schema.md, "Why the rule FK
           carries account_id"), so a move splits the rule on a date. -->
      <div v-if="isEditing">
        <Button
          :id="MOVE_IDS.button"
          type="button"
          variant="outline"
          class="w-full"
          :disabled="moveBlocker !== null || saving"
          :aria-describedby="moveBlocker ? MOVE_IDS.blocker : undefined"
          @click="setMoving(true)"
        >
          <ArrowRightLeft aria-hidden="true" class="size-4" />
          Move to another account
        </Button>
        <!-- Always in the page, so the reason is announced when an edit makes it appear. -->
        <p :id="MOVE_IDS.blocker" aria-live="polite" class="text-xs text-muted-foreground">
          <span v-if="moveBlocker" class="block pt-2">{{ moveBlocker }}</span>
        </p>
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
            :class="cn(DAY_TOGGLE, option.value < 0 && 'col-span-4')"
          >
            <span class="sr-only">{{ option.name }}</span>
            <span aria-hidden="true">{{ option.label }}</span>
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
            :class="DAY_TOGGLE"
          >
            <span class="sr-only">{{ option.name }}</span>
            <span aria-hidden="true">{{ option.label }}</span>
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
