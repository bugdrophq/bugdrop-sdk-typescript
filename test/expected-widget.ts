import { existsSync, readFileSync } from 'node:fs';

// CI separately checks the audit record against the exact approved patch.
const audit = '.github/widget-selection.json';
const digest = existsSync(audit)
  ? JSON.parse(readFileSync(audit, 'utf8')).request.digest
  : 'ade0221c97c51cc1b9cd28584a4b1b5577d9be1c02218b0739b5563f12fb7ab0';
export const expectedWidget = `https://widget.bugdrop.dev/widget.managed.${digest}.js`;
