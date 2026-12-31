<script setup lang="ts">
/** One transaction, as every step of the import lists it. */
import MoneyText from '@/components/MoneyText.vue'
import { formatDateLong } from '@/lib/format'
import type { StatementTransaction } from '~~/domain/import/statement'

const props = defineProps<{ transaction: StatementTransaction }>()
</script>

<template>
  <span class="flex items-baseline justify-between gap-3 text-sm">
    <span class="min-w-0">
      <span class="block truncate">{{ props.transaction.description }}</span>
      <span class="text-xs text-muted-foreground">{{ formatDateLong(props.transaction.date) }}</span>
    </span>
    <MoneyText :amount="props.transaction.amount" signed cents />
  </span>
</template>
