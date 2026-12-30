import { createRedactor, detectLevel, MASK, sanitizeLine } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

describe('log protection', () => {
  const redact = createRedactor(['valor-super-secreto', 'a b&c=d']);

  it('hides stored secrets, including their URL encoded form', () => {
    expect(redact('token=valor-super-secreto fim')).not.toContain('valor-super-secreto');
    expect(redact(`GET /x?k=${encodeURIComponent('a b&c=d')}`)).toContain(MASK);
  });

  it('hides well known credential shapes that were never stored', () => {
    const line = redact(
      'postgres://app:senha-do-banco@db:5432/x Authorization: Bearer abcdefghijklmnopqrstuvwx',
    );
    expect(line).not.toContain('senha-do-banco');
    expect(line).not.toContain('abcdefghijklmnopqrstuvwx');
    expect(line).toContain('postgres://app:');
  });

  it('removes terminal escape sequences and control bytes', () => {
    expect(sanitizeLine('\u001b[31mvermelho\u001b[0m\u0007 \u001b]0;titulo\u0007ok')).toBe('vermelho ok');
  });

  it('reads the level from JSON and from conventional prefixes', () => {
    expect(detectLevel('{"level":"warning","msg":"x"}')).toBe('warn');
    expect(detectLevel('[ERROR] falhou')).toBe('error');
    expect(detectLevel('FATAL: sem memória')).toBe('error');
    expect(detectLevel('nenhum erro por aqui')).toBeNull();
  });
});
