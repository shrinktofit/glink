// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitImageMediaType, GitIndexAction, type FileDiffResponse } from '@glink/protocol/git';
import GitFileDiff from '../src/components/git/git-file-diff.vue';
import { GitIndexScope } from '../src/git/git-index-target.ts';

enableAutoUnmount(afterEach);
const raster: FileDiffResponse = {
  original: '',
  modified: '',
  image: {
    original: { url: '/old.png', mediaType: GitImageMediaType.png, byteLength: 1024 },
    modified: { url: '/new.png', mediaType: GitImageMediaType.png, byteLength: 2048 },
  },
};

function openDiff(diff = raster) {
  return mount(GitFileDiff, {
    props: {
      path: 'image.png',
      diff,
      indexPath: 'image.png',
      indexAction: GitIndexAction.stage,
    },
    global: {
      stubs: {
        DiffView: {
          props: ['original', 'modified'],
          template: '<pre>{{ original }}|{{ modified }}</pre>',
        },
      },
    },
  });
}

describe('File diff displays images independently of the text editor', () => {
  it('renders both versions, switches to a wipe, and stages the whole image', async () => {
    /// @case Open a raster diff in the unstaged area and switch comparison modes.
    /// @expect Show both resources, make the divider keyboard-accessible and retain file staging.
    const wrapper = openDiff();
    await vi.dynamicImportSettled();
    await flushPromises();
    expect(wrapper.findAll('img').map((img) => img.attributes('src')))
      .toEqual(['/old.png', '/new.png']);
    expect(wrapper.find('pre').exists()).toBe(false);
    await wrapper.get('button[aria-label="Wipe comparison"]').trigger('click');
    const divider = wrapper.get('[role="slider"]');
    expect(divider.attributes('aria-valuenow')).toBe('50');
    await divider.trigger('keydown', { key: 'ArrowRight' });
    expect(divider.attributes('aria-valuenow')).toBe('51');
    await wrapper.get('button[aria-label="Stage image"]').trigger('click');
    expect(wrapper.emitted('changeIndex')).toEqual([
      [{ scope: GitIndexScope.file, path: 'image.png' }, GitIndexAction.stage],
    ]);
    await wrapper.setProps({ indexDisabled: true });
    expect(wrapper.get<HTMLButtonElement>('button[aria-label="Stage image"]').element.disabled)
      .toBe(true);
  });

  it('shows an added SVG as one image while retaining its source', async () => {
    /// @case A newly added SVG is previewed, then the user switches to its source.
    /// @expect Use one full-width image, omit empty comparison controls and retain source access.
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';
    const wrapper = openDiff({
      original: '',
      modified: source,
      image: { modified: { url: '/new.svg', mediaType: GitImageMediaType.svg, byteLength: 70 } },
    });
    await vi.dynamicImportSettled();
    await flushPromises();
    expect(wrapper.findAll('img')).toHaveLength(1);
    expect(wrapper.findAll('.image-side')).toHaveLength(1);
    expect(wrapper.findAll('.image-metadata > div')).toHaveLength(1);
    expect(wrapper.text()).toContain('Added');
    expect(wrapper.text()).not.toContain('Does not exist');
    expect(wrapper.find('[aria-label="Wipe comparison"]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="Side by side"]').exists()).toBe(false);
    await wrapper.get('button[aria-label="Source"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('pre').text()).toContain(source);
    expect(wrapper.findAll('img')).toHaveLength(0);
  });

  it('shows a removed image without an empty new side', async () => {
    /// @case Open a deletion with only the old image available.
    /// @expect Show the old image once, mark it removed and omit the comparison divider.
    const wrapper = openDiff({
      original: '',
      modified: '',
      image: { original: raster.image!.original },
    });
    await vi.dynamicImportSettled();
    await flushPromises();
    expect(wrapper.findAll('img').map((image) => image.attributes('src'))).toEqual(['/old.png']);
    expect(wrapper.findAll('.image-side')).toHaveLength(1);
    expect(wrapper.text()).toContain('Removed');
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Does not exist');
  });

  it('retains the unchanged image when only the working image refreshes', async () => {
    /// @case Both images load, then a background refresh changes only the working image URL.
    /// @expect Keep the already loaded old image and its dimensions while the new side loads.
    const wrapper = openDiff();
    await vi.dynamicImportSettled();
    await flushPromises();
    for (const image of wrapper.findAll('img')) {
      Object.defineProperties(image.element, {
        naturalWidth: { configurable: true, value: 200 },
        naturalHeight: { configurable: true, value: 100 },
      });
      await image.trigger('load');
    }
    expect(wrapper.findAll('.image-metadata > div')[0].text()).toContain('200 × 100');
    const original = wrapper.findAll('img')[0].element;
    await wrapper.setProps({ diff: {
      ...raster,
      image: { ...raster.image, modified: { ...raster.image!.modified!, url: '/updated.png' } },
    } });
    expect(wrapper.findAll('img')[0].element).toBe(original);
    expect(wrapper.findAll('.image-metadata > div')[0].text()).toContain('200 × 100');
  });
});
