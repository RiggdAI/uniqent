import type { PureAdapter } from '@uniqent/adapter-sdk/pure';
import { capture, captureInputs } from './capture.js';
import { inputs, planInstall, translate } from './translate.js';

/** Browser-safe Codex translation + capture (shared by the CLI and Studio). */
export const codexPure: PureAdapter = {
  id: 'codex',
  displayName: 'Codex',
  inputs,
  plan: planInstall,
  translate,
  captureInputs,
  capture,
};
export { EnvKeyConflictError, MissingCredentialError } from './translate.js';
export { DuplicateSkillError } from './capture.js';
export { CodexConfigError } from './config.js';
export { UncapturableServerError } from './mcp.js';
