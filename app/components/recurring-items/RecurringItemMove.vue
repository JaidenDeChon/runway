<script setup lang="ts">
/**
 * The "Move to another account" step of the recurring-item editor (issue #69).
 *
 * A step of its own rather than an editable Account field, because the outcome
 * is two rules, not one changed one: the old account keeps what already
 * happened and the new account takes what is still to come. "From when" is
 * therefore a question the user answers here, not a default applied for them.
 */
import { computed, reactive, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useRunwayData } from '@/composables/useRunwayData'
import { useToday } from '@/composables/useToday'
import { formatDateShort } from '@/lib/format'
import {
  MOVE_IDS,
  moveDateProblem,
  moveDestinations,
  seedMoveForm,
} from '@/lib/recurring-item-move'
import { nextOccurrenceOnOrAfter } from '~~/domain/cadence'
import type { RecurringItem } from '~~/domain/types'

const props = defineProps<{ item: RecurringItem }>()
const emit = defineEmits<{ back: []; moved: [] }>()

const { accounts, accountName, moveRecurringItem } = useRunwayData()
const today = useToday()

const destinations = computed(() => moveDestinations(props.item, accounts.value))
const form = reactive(seedMoveForm(props.item, destinations.value, today.value))
const moving = ref(false)
const errorMessage = ref<string | null>(null)

const problem = computed(() => moveDateProblem(props.item, form.from, today.value))
const canMove = computed(() => problem.value === null && form.toAccountId !== '')

const outcome = computed(() => {
  if (problem.value !== null) return null
  const first = nextOccurrenceOnOrAfter(props.item, form.from)
  if (first === null) return null
  return `${formatDateShort(first)} will be the first one on ${accountName(form.toAccountId)}. Anything before that stays on ${accountName(props.item.accountId)}.`
})

async function onMove(): Promise<void> {
  if (!canMove.value) return
  moving.value = true
  errorMessage.value = null
  try {
    await moveRecurringItem({
      item: props.item,
      toAccountId: form.toAccountId,
      from: form.from,
      today: today.value,
    })
    emit('moved')
  } catch (err) {
    errorMessage.value =
      err instanceof Error && err.message === 'save-failed-gone'
        ? 'This item or that account is no longer there. Reload the page and try again.'
        : 'Could not move this item. Check your connection and try again.'
  } finally {
    moving.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-4" @submit.prevent="onMove">
    <div class="flex flex-col gap-2">
      <Label :for="MOVE_IDS.account">New account</Label>
      <Select
        :model-value="form.toAccountId"
        @update:model-value="(value) => value && (form.toAccountId = value as string)"
      >
        <SelectTrigger :id="MOVE_IDS.account" class="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="account in destinations" :key="account.id" :value="account.id">
            {{ account.name }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>

    <div class="flex flex-col gap-2">
      <Label :for="MOVE_IDS.from">Move from this date on</Label>
      <Input
        :id="MOVE_IDS.from"
        v-model="form.from"
        type="date"
        :min="today"
        :max="props.item.endsOn"
        class="w-full font-mono"
        :aria-invalid="problem !== null"
        :aria-describedby="MOVE_IDS.outcome"
      />
      <p
        :id="MOVE_IDS.outcome"
        aria-live="polite"
        :class="problem ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'"
      >
        {{ problem ?? outcome }}
      </p>
    </div>

    <p v-if="errorMessage" role="alert" class="text-sm text-destructive">{{ errorMessage }}</p>

    <div class="flex justify-end gap-2 pt-1">
      <Button type="button" variant="outline" :disabled="moving" @click="emit('back')">Back</Button>
      <Button type="submit" :disabled="!canMove || moving">Move item</Button>
    </div>
  </form>
</template>
