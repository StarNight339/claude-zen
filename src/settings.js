export const DEFAULTS = {
  backend: 'code', // 'code' = Claude Code on this computer, 'api' = Anthropic API key
  apiKey: '',
  model: 'claude-sonnet-5-5',
  effort: '', // '' = the model's own default
  requireApproval: true,
  maxSteps: 40,
  instructions: '',
  saveHistory: true,
};

export const getSettings = async () => ({ ...DEFAULTS, ...(await browser.storage.local.get(Object.keys(DEFAULTS))) });
