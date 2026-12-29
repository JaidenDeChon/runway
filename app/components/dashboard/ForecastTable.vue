<script setup lang="ts">
/**
 * The chart's figures as a table (issue #20).
 *
 * A line is no use to someone who can't see it, and the arrow keys only read
 * one day at a time. This is every day the chart draws, from the same arrays,
 * so the two can't disagree. It's for everyone, not only a screen reader: a
 * table is also how you look up what the balance is on the 14th.
 */
import { onMounted, useTemplateRef } from 'vue'
import MoneyText from '@/components/MoneyText.vue'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { ChartSeries } from '@/lib/burndown'
import { formatDateLong } from '@/lib/format'
import type { IsoDate } from '~~/domain/dates'
import type { DayPoint, Occurrence } from '~~/domain/projection'

const props = defineProps<{
  days: readonly IsoDate[]
  series: readonly ChartSeries[]
  combined: readonly DayPoint[] | null
  occurrencesByDay: ReadonlyMap<IsoDate, readonly Occurrence[]>
  todayIndex: number
}>()

const scroller = useTemplateRef<HTMLElement>('scroller')

// Opens on today, with the two weeks behind it a scroll up. Offsets rather than
// scrollIntoView, which would move the page as well.
onMounted(() => {
  const box = scroller.value
  const header = box?.querySelector('thead')
  const today = box?.querySelector<HTMLElement>('[aria-current=date]')
  if (box && header && today) box.scrollTop = today.offsetTop - header.offsetHeight
})
</script>

<template>
  <!-- The one scroller, in both directions, so the header row and the days can
       stay in view. Focusable because the keyboard has no other way to scroll. -->
  <div
    ref="scroller"
    role="region"
    aria-label="Balance forecast table"
    tabindex="0"
    class="max-h-[60vh] overflow-auto rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 *:data-[slot=table-container]:overflow-visible"
  >
    <Table>
      <TableCaption class="sr-only">
        Each account's balance at the end of each day. Days after today are projected.
      </TableCaption>
      <TableHeader class="sticky top-0 z-10 bg-card shadow-[0_1px_0_var(--border)]">
        <TableRow>
          <TableHead scope="col" class="sticky left-0 bg-card">Day</TableHead>
          <TableHead v-for="entry in props.series" :key="entry.id" scope="col" class="text-right">
            {{ entry.name }}
          </TableHead>
          <TableHead v-if="props.combined" scope="col" class="text-right">Combined</TableHead>
          <TableHead scope="col">Due</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow
          v-for="(date, index) in props.days"
          :key="date"
          :aria-current="index === props.todayIndex ? 'date' : undefined"
          class="hover:bg-transparent"
        >
          <TableHead scope="row" class="sticky left-0 bg-card font-normal">
            {{ formatDateLong(date) }}
            <span v-if="index === props.todayIndex" class="block text-xs text-muted-foreground">
              Today
            </span>
          </TableHead>
          <TableCell v-for="entry in props.series" :key="entry.id" class="text-right">
            <MoneyText v-if="entry.points[index]" :amount="entry.points[index].balance" />
          </TableCell>
          <TableCell v-if="props.combined" class="text-right">
            <MoneyText v-if="props.combined[index]" :amount="props.combined[index].balance" />
          </TableCell>
          <TableCell>
            <span
              v-for="occurrence in props.occurrencesByDay.get(date) ?? []"
              :key="occurrence.id"
              class="block"
            >
              {{ occurrence.label }}
              <MoneyText :amount="occurrence.amount" signed />
            </span>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </div>
</template>
