import { isReservedKey, VARIABLE_KEY_PATTERN } from '@oxcloud/contracts';

export interface EnvFileEntry {
  key: string;
  value: string;
  line: number;
}

export interface EnvFileProblem {
  line: number;
  message: string;
}

export interface ParsedEnvFile {
  entries: EnvFileEntry[];
  problems: EnvFileProblem[];
  duplicates: string[];
}

const DOUBLE_QUOTE_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };

/**
 * Parses pasted `.env` content as data. `$VAR`, backticks and `$(...)` are kept
 * literally: nothing is ever substituted or executed.
 */
export function parseEnvFile(content: string): ParsedEnvFile {
  const entries = new Map<string, EnvFileEntry>();
  const duplicates = new Set<string>();
  const problems: EnvFileProblem[] = [];
  const text = content.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
  let position = 0;
  let line = 0;

  const readLine = () => {
    const end = text.indexOf('\n', position);
    const value = text.slice(position, end === -1 ? text.length : end);
    position = end === -1 ? text.length : end + 1;
    line += 1;
    return value;
  };

  while (position < text.length) {
    const start = position;
    const raw = readLine();
    const startLine = line;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = /^\s*(?:export\s+)?([^=\s]+)\s*=\s*/.exec(raw);
    if (!match) {
      problems.push({ line: startLine, message: 'linha sem o formato CHAVE=valor' });
      continue;
    }
    const key = match[1]!;
    const rest = raw.slice(match[0].length);
    let value: string;

    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      // Quoted values may span lines, so scan the original text from the opening quote.
      let cursor = start + match[0].length + 1;
      let collected = '';
      let closed = false;
      while (cursor < text.length) {
        const char = text[cursor]!;
        if (quote === '"' && char === '\\' && cursor + 1 < text.length) {
          const next = text[cursor + 1]!;
          collected += DOUBLE_QUOTE_ESCAPES[next] ?? `\\${next}`;
          cursor += 2;
          continue;
        }
        if (char === quote) {
          closed = true;
          break;
        }
        collected += char;
        cursor += 1;
      }
      if (!closed) {
        problems.push({ line: startLine, message: `aspas não fechadas em ${key}` });
        continue;
      }
      const lineEnd = text.indexOf('\n', cursor);
      const tail = text.slice(cursor + 1, lineEnd === -1 ? text.length : lineEnd).trim();
      const consumed = text.slice(position, cursor + 1).split('\n').length - 1;
      line += Math.max(0, consumed);
      position = lineEnd === -1 ? text.length : lineEnd + 1;
      if (tail && !tail.startsWith('#')) {
        problems.push({ line: startLine, message: `conteúdo após o fechamento das aspas em ${key}` });
        continue;
      }
      value = collected;
    } else {
      const comment = rest.search(/(^|\s)#/);
      value = (comment === -1 ? rest : rest.slice(0, comment)).trim();
    }

    if (!VARIABLE_KEY_PATTERN.test(key)) {
      problems.push({ line: startLine, message: `chave inválida: ${key}` });
      continue;
    }
    if (isReservedKey(key)) {
      problems.push({ line: startLine, message: `chave reservada pela plataforma: ${key}` });
      continue;
    }
    if (entries.has(key)) duplicates.add(key);
    entries.set(key, { key, value, line: startLine });
  }

  return { entries: [...entries.values()], problems, duplicates: [...duplicates] };
}
