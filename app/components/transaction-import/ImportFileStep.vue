<script setup lang="ts">
/** Step one: which account, and which file. */
import { computed, ref, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { BANK_FILE_TYPES, type BankFile, readBankFile } from '@/lib/transaction-import'
import type { Statement } from '~~/domain/import/statement'
import { UnreadableStatement } from '~~/domain/import/statement'
import type { Account } from '~~/domain/types'
import ImportSelect from './ImportSelect.vue'

const props = defineProps<{ accounts: readonly Account[]; busy: boolean }>()
const accountId = defineModel<string>('accountId', { required: true })
const emit = defineEmits<{
  cancel: []
  /** `statement` is null when the file is a CSV, whose columns still need naming. */
  chosen: [file: BankFile, statement: Statement | null]
}>()

const file = shallowRef<BankFile | null>(null)
const problem = ref<string | null>(null)
const statementIndex = ref(0)

const statements = computed(() => (file.value?.kind === 'ofx' ? file.value.statements : []))

const accountOptions = computed(() =>
  props.accounts.map(({ id, name }) => ({ value: id, label: name })),
)
const statementOptions = computed(() =>
  statements.value.map(({ accountEnding }, index) => ({
    value: index,
    label: `Account ending ${accountEnding}`,
  })),
)

async function onPick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const picked = input.files?.[0]
  file.value = null
  problem.value = null
  statementIndex.value = 0
  if (!picked) return
  // Another file can be picked while a large one is still being read.
  const isStillPicked = (): boolean => input.files?.[0] === picked
  try {
    const bytes = new Uint8Array(await picked.arrayBuffer())
    if (isStillPicked()) file.value = readBankFile(bytes)
  } catch (err) {
    if (!isStillPicked()) return
    problem.value =
      err instanceof UnreadableStatement
        ? err.message
        : 'This file could not be opened. Download it from your bank again and retry.'
  }
}

function onContinue(): void {
  if (!file.value) return
  emit('chosen', file.value, statements.value[statementIndex.value] ?? null)
}
</script>

<template>
  <form class="flex flex-col gap-4" @submit.prevent="onContinue">
    <ImportSelect
      id="import-account"
      v-model="accountId"
      label="Import into"
      :options="accountOptions"
    />

    <div class="flex flex-col gap-2">
      <Label for="import-file">File from your bank</Label>
      <Input
        id="import-file"
        type="file"
        :accept="BANK_FILE_TYPES"
        :aria-invalid="problem !== null"
        aria-describedby="import-file-problem import-file-help"
        @change="onPick"
      />
      <p
        id="import-file-problem"
        aria-live="polite"
        class="text-sm text-destructive empty:hidden"
      >{{ problem }}</p>
      <p id="import-file-help" class="text-xs text-muted-foreground">
        CSV, OFX or QFX, from your bank's download or export page. The file stays on this device.
        Only the transactions you approve are saved.
      </p>
    </div>

    <ImportSelect
      v-if="statements.length > 1"
      id="import-statement"
      v-model="statementIndex"
      label="This file has several accounts"
      :options="statementOptions"
    />

    <div class="flex justify-end gap-2 pt-1">
      <Button type="button" variant="outline" @click="emit('cancel')">Cancel</Button>
      <Button type="submit" :disabled="!file || !accountId || props.busy">Continue</Button>
    </div>
  </form>
</template>
