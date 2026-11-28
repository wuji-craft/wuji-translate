<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue';
import { Menu, Plus, X } from '@lucide/vue';
import {
  DialogClose, DialogContent, DialogDescription, DialogOverlay,
  DialogPortal, DialogRoot, DialogTitle, DialogTrigger,
} from 'reka-ui';
import { useI18n } from 'vue-i18n';
import OptionsNavigation from './OptionsNavigation.vue';
import GlossaryPage from '../../features/glossary/GlossaryPage.vue';
import ShortcutsPage from '../../features/shortcuts/ShortcutsPage.vue';
import SiteRulesPage from '../../features/site-rules/SiteRulesPage.vue';
import CachePage from '../../features/cache/CachePage.vue';
import InputTranslationPage from '../../features/input-translation/InputTranslationPage.vue';
import { ToastHost } from '../../utils/toast';
import { resolveOptionsPage, type OptionsPageId } from './pages';

const { t } = useI18n();
const hash = ref(window.location.hash);
const activePage = computed(() => resolveOptionsPage(hash.value));
const navigationOpen = ref(false);
const glossaryDetail = ref(false);
const glossaryPage = ref<InstanceType<typeof GlossaryPage> | null>(null);
const pageHeading = ref<HTMLHeadingElement | null>(null);
const mobileViewport = window.matchMedia('(max-width: 700px)');
const isMobile = ref(mobileViewport.matches);
let focusAfterNavigation = false;

watchEffect(() => {
  document.title = `${t('extName')} · ${t(activePage.value.titleKey)}`;
});

function focusHeading() {
  pageHeading.value?.focus({ preventScroll: true });
}

function navigate(page: OptionsPageId) {
  focusAfterNavigation = navigationOpen.value;
  navigationOpen.value = false;
  hash.value = `#${page}`;
  if (window.location.hash !== hash.value) window.location.hash = hash.value;
  if (!focusAfterNavigation) void nextTick(focusHeading);
}

function handleCloseAutoFocus(event: Event) {
  if (!focusAfterNavigation) return;
  event.preventDefault();
  focusAfterNavigation = false;
  focusHeading();
}

function handleHashChange() {
  hash.value = window.location.hash;
  navigationOpen.value = false;
  void nextTick(focusHeading);
}

function handleViewportChange(event: MediaQueryListEvent) {
  isMobile.value = event.matches;
  if (!event.matches) navigationOpen.value = false;
}

onMounted(() => {
  window.addEventListener('hashchange', handleHashChange);
  mobileViewport.addEventListener('change', handleViewportChange);
});

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', handleHashChange);
  mobileViewport.removeEventListener('change', handleViewportChange);
});
</script>

<template>
  <ToastHost />
  <div class="shell">
    <OptionsNavigation :active-page="activePage.id" @navigate="navigate" />
    <main>
      <div v-if="isMobile" class="mobile-bar">
        <DialogRoot v-model:open="navigationOpen">
          <DialogTrigger class="menu-button" :aria-label="t('optionsOpenNavigation')">
            <Menu aria-hidden="true" />
          </DialogTrigger>
          <DialogPortal>
            <DialogOverlay class="mobile-overlay" />
            <DialogContent class="mobile-drawer" @close-auto-focus="handleCloseAutoFocus">
              <DialogTitle class="sr-only">{{ t('moreSettings') }}</DialogTitle>
              <DialogDescription class="sr-only">{{ t('optionsNavigation') }}</DialogDescription>
              <OptionsNavigation :active-page="activePage.id" @navigate="navigate" />
              <DialogClose class="drawer-close" :aria-label="t('optionsCloseNavigation')">
                <X aria-hidden="true" />
              </DialogClose>
            </DialogContent>
          </DialogPortal>
        </DialogRoot>
        <span class="mobile-brand">
          <img src="/icon/32.png" alt="" width="26" height="26" />{{ t('extName') }}
        </span>
      </div>
      <div class="content">
        <header v-show="activePage.id !== 'glossary' || !glossaryDetail" class="page-heading">
          <div>
            <h1 id="page-title" ref="pageHeading" tabindex="-1">{{ t(activePage.titleKey) }}</h1>
            <p class="description">{{ t(activePage.descriptionKey) }}</p>
          </div>
          <button v-if="activePage.id === 'glossary'" class="gl-button gl-primary" :disabled="!glossaryPage?.canCreateLibrary" @click="glossaryPage?.createLibrary()"><Plus aria-hidden="true" />{{ t('glNewLibrary') }}</button>
        </header>
        <GlossaryPage v-if="activePage.id === 'glossary'" ref="glossaryPage" @detail-change="glossaryDetail = $event" />
        <ShortcutsPage v-else-if="activePage.id === 'shortcuts'" />
        <CachePage v-else-if="activePage.id === 'cache'" />
        <InputTranslationPage v-else-if="activePage.id === 'input'" @edit-shortcut="navigate('shortcuts')" />
        <SiteRulesPage v-else />
      </div>
    </main>
  </div>
</template>
