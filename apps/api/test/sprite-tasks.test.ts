import { describe, expect, it } from 'vitest';
import { taskName } from '../src/core/sprite-tasks.service';

describe('taskName', () => {
  it('fits the Sprites rule: lowercase letters, numbers and dashes', () => {
    for (const label of [
      'case-BMB7ugCwh0CYZKxBbHko8n',
      'box-report-QbpK3',
      'sync refs_2026',
      '---',
    ]) {
      expect(taskName(label)).toMatch(/^[a-z0-9-]+$/);
    }
  });
  it('keeps slugs that differ only in case apart', () => {
    expect(taskName('case-AbC')).not.toBe(taskName('case-abc'));
  });
  it('is stable for the same label', () => {
    expect(taskName('case-X')).toBe(taskName('case-X'));
  });
});
