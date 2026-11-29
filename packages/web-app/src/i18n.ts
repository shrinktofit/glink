import { watch } from 'vue';
import { createI18n, useI18n } from 'vue-i18n';
import en from './locales/en.ts';
import zhCN from './locales/zh-cn.ts';

export enum AppLocale {
  english = 'en',
  simplifiedChinese = 'zh-CN',
}

export const languageOptions = [
  { locale: AppLocale.simplifiedChinese, name: '简体中文' },
  { locale: AppLocale.english, name: 'English' },
];

export const localeStorageKey = 'glink.locale';

export function preferredLocale(): AppLocale {
  const saved = localStorage.getItem(localeStorageKey);
  const option = languageOptions.find((option) => option.locale === saved);
  if (option) {
    return option.locale;
  }
  for (const language of navigator.languages) {
    const base = language.split('-')[0].toLowerCase();
    if (base === 'zh') {
      return AppLocale.simplifiedChinese;
    }
    if (base === 'en') {
      return AppLocale.english;
    }
  }
  return AppLocale.english;
}

export function createGlinkI18n(locale = preferredLocale()) {
  return createI18n<[Messages], string, false>({
    legacy: false,
    locale,
    fallbackLocale: AppLocale.english,
    messages: {
      [AppLocale.english]: en,
      [AppLocale.simplifiedChinese]: zhCN,
    },
  });
}

export function useLocalePreference() {
  const { locale } = useI18n({ useScope: 'global' });
  watch(locale, (value) => {
    localStorage.setItem(localeStorageKey, value);
  });
  watch(locale, (value) => {
    document.documentElement.lang = value;
  }, { immediate: true });
}

type Messages = typeof en;

declare module 'vue-i18n' {
  // Vue I18n requires interface augmentation for the global message schema.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  export interface DefineLocaleMessage extends Messages {
  }
}
