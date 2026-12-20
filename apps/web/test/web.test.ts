import { describe, it, expect } from 'vitest';
import { escapeHtml, safeCsvCell, generateSecureTempPassword } from '../src/utils/sanitize';

describe('Web Application Utility Unit Tests', () => {
  it('escapeHtml escapes XSS-sensitive characters', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
    );
    expect(escapeHtml("O'Reilly & Co")).toBe('O&#39;Reilly &amp; Co');
    expect(escapeHtml(null)).toBe('');
  });

  it('safeCsvCell neutralizes spreadsheet formula injection and escapes quotes', () => {
    expect(safeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(safeCsvCell('+919822011223')).toBe('"\'+919822011223"');
    expect(safeCsvCell('Normal "Text"')).toBe('"Normal ""Text"""');
    expect(safeCsvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"');
  });

  it('generateSecureTempPassword creates requested length from safe alphabet', () => {
    const p1 = generateSecureTempPassword(14);
    const p2 = generateSecureTempPassword(14);
    expect(p1).toHaveLength(14);
    expect(p2).toHaveLength(14);
    expect(p1).not.toBe(p2);
  });
});
