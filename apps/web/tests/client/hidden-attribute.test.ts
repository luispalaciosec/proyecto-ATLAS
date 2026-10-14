import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// jsdom does not apply stylesheets, so the rule itself is checked. Without it, an element whose
// class sets display (such as .form-field) stays visible despite the hidden attribute.
describe('hidden attribute', () => {
  it('is enforced globally in the app stylesheet', () => {
    const css = readFileSync(new URL('../../src/client/styles/app.css', import.meta.url), 'utf8');

    expect(css).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  });
});
