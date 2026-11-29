// @vitest-environment happy-dom
import { config, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createVuetify, useLocale } from 'vuetify';
import { VTooltip } from 'vuetify/components/VTooltip';
import { createVueI18nAdapter } from 'vuetify/locale/adapters/vue-i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitDiffType, GitRevisionKind } from '@glink/protocol/git';
import { BaselineRefState } from '@glink/protocol/workspace';
import { appKey } from '../src/app-context.ts';
import { RouteName } from '../src/router.ts';
import {
  AppLocale,
  createGlinkI18n,
  localeStorageKey,
  preferredLocale,
  useLocalePreference,
} from '../src/i18n.ts';
import GlinkMenu from '../src/components/glink-menu.vue';
import GitRefSelect from '../src/components/git/git-ref-select.vue';
import DiffTree from '../src/components/diff-tree.vue';
import WorkspaceBaselineEditor from '../src/components/workspace/workspace-baseline-editor.vue';

enableAutoUnmount(afterEach);
const defaultPlugins = config.global.plugins;

beforeEach(() => {
  config.global.plugins = [];
  localStorage.clear();
});
afterEach(() => {
  config.global.plugins = defaultPlugins;
  vi.restoreAllMocks();
});

describe('Application language', () => {
  it('prefers a saved choice, then the first supported browser language', () => {
    /// @case Browser language priorities differ from the user's saved language choice.
    /// @expect Keep an explicit choice; otherwise match browser priorities and ignore stale values.
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en-GB', 'zh-CN']);
    expect(preferredLocale()).toBe(AppLocale.english);
    localStorage.setItem(localeStorageKey, AppLocale.simplifiedChinese);
    expect(preferredLocale()).toBe(AppLocale.simplifiedChinese);
    localStorage.setItem(localeStorageKey, 'unsupported');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW', 'en-US']);
    expect(preferredLocale()).toBe(AppLocale.simplifiedChinese);
  });

  it('switches language without remounting drafts and remembers the choice', async () => {
    /// @case Switch language while a form contains an unsaved draft, then reopen the application.
    /// @expect Translate immediately without reloading or remounting; retain the local preference.
    const unmounted = vi.fn();
    const Harness = {
      components: { GlinkMenu },
      setup() {
        useLocalePreference();
        const { t } = useI18n();
        const draft = ref('Unsaved commit message');
        onUnmounted(unmounted);
        return { t, draft };
      },
      template: '<glink-menu /><input v-model="draft"><p>{{ t("git.fetchAll") }}</p>',
    };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: RouteName.starter, component: { template: '<div />' } },
        { path: '/workspace',
          name: RouteName.workspaceStarter,
          component: { template: '<div />' } },
        { path: '/worktree/:worktreePath',
          name: RouteName.worktree,
          component: { template: '<div />' } },
      ],
    });
    await router.push('/');
    const i18n = createGlinkI18n(AppLocale.english);
    const wrapper = mount(Harness, {
      global: {
        plugins: [i18n, router],
        provide: { [appKey as symbol]: { gitRepoService: { repoPath: 'C:/temporary/repo' } } },
      },
    });
    const reload = vi.spyOn(window.location, 'reload');
    const input = wrapper.get('input').element;
    await wrapper.get('[aria-label="Glink menu"]').trigger('click');
    await wrapper.get('[role="menuitemradio"][lang="zh-CN"]').trigger('click');
    expect(wrapper.get('p').text()).toBe('获取所有远端更新');
    expect(wrapper.get('input').element).toBe(input);
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('Unsaved commit message');
    expect(unmounted).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(localStorage.getItem(localeStorageKey)).toBe('zh-CN');
    expect(createGlinkI18n().global.t('git.fetchAll')).toBe('获取所有远端更新');
    await wrapper.get('[aria-label="Glink 菜单"]').trigger('click');
    expect(wrapper.get('[lang="zh-CN"]').attributes('aria-checked')).toBe('true');
    await wrapper.get('[lang="en"]').trigger('click');
    expect(wrapper.get('p').text()).toBe('Fetch All');
    expect(localStorage.getItem(localeStorageKey)).toBe('en');
  });

  it('updates reference choices, file markers and Vuetify together', async () => {
    /// @case Change language with a reference field and a selected changed file already displayed.
    /// @expect Switch vendor and application labels while preserving reference and file selection.
    const i18n = createGlinkI18n(AppLocale.english);
    const vuetify = createVuetify({
      locale: { adapter: createVueI18nAdapter({ i18n, useI18n }) },
    });
    const Harness = {
      components: { GitRefSelect, DiffTree },
      setup() {
        const { t } = useI18n();
        const vendor = useLocale();
        const revision = ref({ kind: GitRevisionKind.commit, revision: 'abcdef12' });
        const selected = ref('src/a.ts');
        const files = [{ type: GitDiffType.modified, path: 'src/a.ts' }];
        return {
          t,
          vendor,
          revision,
          selected,
          files,
        };
      },
      template: `
        <p>{{ vendor.t('$vuetify.noDataText') }}</p>
        <git-ref-select v-model="revision" :references="[]" :label="t('workspace.baseline')" />
        <diff-tree v-model="selected" :items="files" repo-path="C:/temporary/repo" />
      `,
    };
    const wrapper = mount(Harness, { global: { plugins: [i18n, vuetify, createPinia()] } });
    const input = wrapper.get('input').element;
    expect(wrapper.get('p').text()).toBe('No data available');
    expect(wrapper.findAll('option').map((option) => option.text()))
      .toEqual(['Branch', 'Tag', 'Commit']);
    expect(wrapper.get('.diff-marker').attributes('title')).toBe('Modified');
    i18n.global.locale.value = AppLocale.simplifiedChinese;
    await nextTick();
    expect(wrapper.get('p').text()).toBe('没有数据');
    expect(wrapper.findAll('option').map((option) => option.text())).toEqual(['分支', '标签', '提交']);
    expect(wrapper.get('.diff-marker').attributes('title')).toBe('已修改');
    expect(wrapper.get('input').element).toBe(input);
    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('abcdef12');
    expect(wrapper.get('[data-current="true"]').attributes('title')).toBe('src/a.ts');
  });

  it('translates a live baseline comparison without fetching it again', async () => {
    /// @case A baseline reference is behind by two commits when the language changes.
    /// @expect Translate the comparison and reference picker without resetting or refetching.
    const i18n = createGlinkI18n(AppLocale.english);
    const compare = vi.fn().mockResolvedValue({
      state: BaselineRefState.available,
      commit: 'bbbbbbbb',
      aheadCount: 0,
      behindCount: 2,
    });
    const wrapper = mount(WorkspaceBaselineEditor, {
      props: {
        modelValue: { commit: 'aaaaaaaa', ref: 'refs/heads/main' },
        references: [{
          kind: GitRevisionKind.branch,
          name: 'main',
          ref: 'refs/heads/main',
          commit: 'bbbbbbbb',
          current: true,
        }],
        compare,
      },
      global: {
        plugins: [i18n,
          createVuetify({
            components: { VTooltip },
            locale: { adapter: createVueI18nAdapter({ i18n, useI18n }) },
          })],
      },
    });
    await flushPromises();
    expect(wrapper.getComponent(VTooltip).props('text')).toContain('2 commits behind main');
    i18n.global.locale.value = AppLocale.simplifiedChinese;
    await nextTick();
    expect(wrapper.getComponent(VTooltip).props('text')).toContain('基线落后 main 2 个提交');
    expect(compare).toHaveBeenCalledOnce();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });
});
