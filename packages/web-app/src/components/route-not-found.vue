<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { RouteName } from '../router.js';

const { t } = useI18n();
</script>
<template>
  <main class="not-found ws-panel">
    <h1>{{ t('app.pageNotFound') }}</h1>
    <router-link
      class="ws-button"
      :to="{ name: RouteName.starter }"
    >{{ t('app.backToStart') }}</router-link>
  </main>
</template>
<style scoped lang="less">
.not-found {
  flex: 1;
  display: grid;
  place-content: center;
  gap: 1em;
  text-align: center;
}
h1 {
  font-size: 1.4em;
  font-weight: 500;
}
a {
  color: var(--ws-blue);
  text-decoration: none;
  justify-self: center;
}
</style>
