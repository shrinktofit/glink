import { config } from '@vue/test-utils';
import { AppLocale, createGlinkI18n } from '../src/i18n.ts';

config.global.plugins.push({
  install(app) {
    app.use(createGlinkI18n(AppLocale.english));
  },
});
