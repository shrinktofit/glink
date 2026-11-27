import { config } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import { afterAll, beforeAll } from 'vitest';

const plugins = config.global.plugins;
const stubs = config.global.stubs;
// happy-dom has no viewport or layout hit-testing APIs used by connected overlays.
beforeAll(() => {
  Object.defineProperty(globalThis, 'visualViewport', { configurable: true,
    value: Object.assign(new EventTarget(), {
      width: 1024,
      height: 768,
      offsetLeft: 0,
      offsetTop: 0,
      scale: 1,
    }) });
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] });
});
beforeAll(() => {
  config.global.plugins = [...plugins, createVuetify()];
  config.global.stubs = { ...stubs, teleport: true };
});
afterAll(() => {
  config.global.plugins = plugins;
  config.global.stubs = stubs;
});
