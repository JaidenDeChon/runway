<script setup lang="ts" generic="Value extends string | number">
/** A labelled choice from a short list, as the column-matching step repeats six times. */
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const props = defineProps<{
  id: string
  label: string
  options: readonly { readonly value: Value; readonly label: string }[]
}>()
const model = defineModel<Value>({ required: true })
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <Label :for="props.id">{{ props.label }}</Label>
    <Select v-model="model">
      <SelectTrigger :id="props.id" class="w-full min-w-0">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem v-for="option in props.options" :key="option.value" :value="option.value">
          {{ option.label }}
        </SelectItem>
      </SelectContent>
    </Select>
  </div>
</template>
