/** Keep copying available on LAN HTTP origins, which have no Clipboard API. */
export async function copyText(text: string, container: HTMLElement) {
  if (navigator.clipboard) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const input = document.createElement('textarea');
  input.value = text;
  input.readOnly = true;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  container.append(input);
  try {
    input.select();
    if (!document.execCommand('copy')) {
      throw new Error('浏览器未允许复制到剪贴板。');
    }
  } finally {
    input.remove();
  }
}
