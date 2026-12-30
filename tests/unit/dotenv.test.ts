import { parseEnvFile } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const values = (content: string) =>
  Object.fromEntries(parseEnvFile(content).entries.map((e) => [e.key, e.value]));

describe('.env import', () => {
  it('keeps substitutions and commands as literal text', () => {
    expect(values('A=$HOME\nB=`id`\nC="$(rm -rf /)"')).toEqual({ A: '$HOME', B: '`id`', C: '$(rm -rf /)' });
  });

  it('handles comments, export, quotes and multiline values', () => {
    const content = 'export A=1 # nota\n# linha\nB="duas\nlinhas"\nC=\'#nao-e-comentario\'\nD=x#y\n';
    expect(values(content)).toEqual({ A: '1', B: 'duas\nlinhas', C: '#nao-e-comentario', D: 'x#y' });
  });

  it('reports problems with the line where they are', () => {
    const parsed = parseEnvFile('PORT=1\n1A=2\nsem igual\nX=1\nX=2\nY="aberta');
    expect(parsed.problems.map((problem) => problem.line)).toEqual([1, 2, 3, 6]);
    expect(parsed.duplicates).toEqual(['X']);
    expect(parsed.entries).toEqual([{ key: 'X', value: '2', line: 5 }]);
  });
});
