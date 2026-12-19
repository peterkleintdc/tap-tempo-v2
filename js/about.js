export function initAbout() {
  const button = document.getElementById('about-button');
  const dialog = document.getElementById('about-dialog');
  const version = document.getElementById('about-version');
  let versionRequest;
  let pointerOpened = false;

  button.addEventListener('click', (event) => {
    // showModal uses the browser's close requests (Escape and Android Back
    // where mapped to the dialog), with no extra entries in browser history.
    pointerOpened = event.detail > 0;
    dialog.showModal();
    versionRequest ??= loadVersion();
  });
  dialog.addEventListener('close', () => {
    // A touch/mouse user can immediately use even Space/Enter pedal mappings.
    if (pointerOpened) button.blur();
  });

  async function loadVersion() {
    version.textContent = 'Loading…';
    try {
      // Fetch the existing release metadata without relying on JSON imports
      // (not available on the oldest Safari versions we support).
      const response = await fetch(new URL('../package.json', import.meta.url));
      if (!response.ok) throw new Error('Release metadata unavailable');
      const metadata = await response.json();
      if (typeof metadata.version !== 'string' || !metadata.version.trim()) {
        throw new Error('Version missing from release metadata');
      }
      version.textContent = metadata.version;
    } catch {
      version.textContent = 'Unavailable';
      versionRequest = null;
    }
  }

  return { button, dialog };
}
