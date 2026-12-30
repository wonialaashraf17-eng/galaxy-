(() => {
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const viewer = document.querySelector('.story-viewer:not([hidden])');
    viewer?.querySelector('.story-close')?.click();
  });
})();
