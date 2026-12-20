const DEFAULTS = { apiKey: '', model: 'claude-sonnet-5-5', requireApproval: true, maxSteps: 40, instructions: '' };
const $ = (id) => document.getElementById(id);

(async () => {
  const s = { ...DEFAULTS, ...(await browser.storage.local.get(Object.keys(DEFAULTS))) };
  $('apiKey').value = s.apiKey;
  $('model').value = s.model;
  $('maxSteps').value = s.maxSteps;
  $('requireApproval').checked = s.requireApproval;
  $('instructions').value = s.instructions;
})();

$('save').onclick = async () => {
  await browser.storage.local.set({
    apiKey: $('apiKey').value.trim(),
    model: $('model').value.trim() || DEFAULTS.model,
    maxSteps: Math.max(1, parseInt($('maxSteps').value, 10) || DEFAULTS.maxSteps),
    requireApproval: $('requireApproval').checked,
    instructions: $('instructions').value,
  });
  $('msg').textContent = 'Saved ✓';
  setTimeout(() => ($('msg').textContent = ''), 1500);
};
