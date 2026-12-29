<script setup lang="ts">
import AppSidebar from '@/components/AppSidebar.vue'
import AppThemeToggle from '@/components/AppThemeToggle.vue'
import AppWhatIfToggle from '@/components/AppWhatIfToggle.vue'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Separator } from '@/components/ui/separator'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { useOccurrenceMaterialization } from '@/composables/useOccurrenceMaterialization'
import { resolveBreadcrumbs } from '@/lib/navigation'

const CONTENT_ID = 'content'

const route = useRoute()
const crumbs = computed(() => resolveBreadcrumbs(route.path))

/**
 * What-if previews the dashboard's projection and nothing else, so its switch
 * rides in the header only while the dashboard is what you are looking at. A
 * trailing slash resolves the same way the breadcrumbs do — `resolveBreadcrumbs`
 * normalizes one, and a control that vanished on `/` versus `//` would be a
 * bug nobody could reproduce on purpose.
 */
const onDashboard = computed(() => route.path.replace(/\/+$/, '') === '')

// Keeps the materialized occurrence horizon current as the calendar
// advances. Client-only and idempotent — see the composable, and
// docs/database/schema.md. `default.vue` is the authenticated shell for `/`,
// `/accounts`, `/recurring-items` and `/will-i-make-it`, and mounts once
// across SPA navigation between them.
useOccurrenceMaterialization().startHorizonUpkeep()

// SSR safety: SidebarProvider's own `defaultOpen` default is
// `!defaultDocument?.cookie.includes('sidebar_state=false')`, which evaluates
// to `true` on the server (no document) but can be `false` on the client.
// For a user who has collapsed the sidebar, that is a guaranteed hydration
// mismatch. Reading the cookie via Nuxt's SSR-aware useCookie and passing it
// explicitly makes both sides agree. SidebarProvider still owns writing the
// cookie back on toggle, so do not also v-model it.
const sidebarOpen = useCookie<boolean>('sidebar_state', { default: () => true })
</script>

<template>
  <SidebarProvider :default-open="sidebarOpen">
    <!-- First in the tab order, so a keyboard user can pass the menu on every
         page instead of walking through it. -->
    <a
      :href="`#${CONTENT_ID}`"
      class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-3 focus:text-sm focus:font-medium focus:ring-3 focus:ring-ring/50 focus:outline-none"
    >
      Skip to content
    </a>
    <AppSidebar />
    <SidebarInset>
      <header
        class="flex h-16 shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12"
      >
        <div class="flex w-full items-center gap-2 px-4">
          <span class="mr-1 shrink-0 text-sm font-semibold tracking-tight">Runway</span>
          <SidebarTrigger />
          <Separator orientation="vertical" class="mr-2 data-[orientation=vertical]:h-4" />
          <Breadcrumb v-if="crumbs">
            <BreadcrumbList>
              <BreadcrumbItem class="hidden md:block">
                <BreadcrumbPage class="text-muted-foreground">{{ crumbs.groupLabel }}</BreadcrumbPage>
              </BreadcrumbItem>
              <BreadcrumbSeparator class="hidden md:block" />
              <BreadcrumbItem>
                <BreadcrumbPage>{{ crumbs.pageTitle }}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <div class="ml-auto flex shrink-0 items-center gap-2">
            <AppWhatIfToggle v-if="onDashboard" />
            <AppThemeToggle />
          </div>
        </div>
      </header>
      <div :id="CONTENT_ID" tabindex="-1" class="flex flex-1 flex-col gap-4 p-4 outline-none">
        <slot />
      </div>
    </SidebarInset>
  </SidebarProvider>
</template>
