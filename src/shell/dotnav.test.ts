import { describe, expect, it } from 'vitest';
import {
  canvasSummary,
  chronologySummary,
  disclosureSummary,
  filesSummary,
  timetableSummary,
} from './dotnav';

describe('dot nav summaries', () => {
  it('chronology counts disputed and to-check only when present', () => {
    expect(chronologySummary(19, 1, 2)).toBe('19 events · 1 disputed · 2 to check');
    expect(chronologySummary(1, 0, 0)).toBe('1 event');
  });

  it('canvas is honest when empty', () => {
    expect(canvasSummary(0, 0)).toContain('No canvas yet');
    expect(canvasSummary(2, 14)).toBe('2 canvases · 14 cards');
  });

  it('timetable names the next milestone and overdue count', () => {
    expect(timetableSummary('Hearing', 126, 0)).toBe('Next: Hearing in 126 days');
    expect(timetableSummary('Hearing', 0, 3)).toBe('Next: Hearing today · 3 overdue');
    expect(timetableSummary(null, null, 0)).toBe('No upcoming milestone');
  });

  it('disclosure reports chain state, including broken', () => {
    expect(disclosureSummary(1, true)).toBe('1 entry · hash chain verified');
    expect(disclosureSummary(4, false)).toContain('BROKEN');
    expect(disclosureSummary(0, null)).toContain('checking');
  });

  it('files counts folders only when there are any', () => {
    expect(filesSummary(26, 1)).toBe('26 files in 1 folder');
    expect(filesSummary(3, 0)).toBe('3 files');
  });
});
