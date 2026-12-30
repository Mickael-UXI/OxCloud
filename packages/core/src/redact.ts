import { LIMITS } from '@oxcloud/config';

export const MASK = '[oculto]';

/** Well known credential shapes, hidden even when the platform never stored them. */
const PATTERNS: [RegExp, string][] = [
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, MASK],
  [/\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}\b/g, MASK],
  [/\bwhsec_[A-Za-z0-9]{10,}\b/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
  [/\b[MNO][A-Za-z\d_-]{23,27}\.[\w-]{6,7}\.[\w-]{27,}\b/g, MASK],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, `$1 ${MASK}`],
  [/((?:postgres|postgresql|mysql|redis|mongodb(?:\+srv)?|amqp):\/\/[^:/\s]*:)[^@\s]+@/gi, `$1${MASK}@`],
  [
    /\b(password|passwd|senha|secret|token|api[_-]?key)(["']?\s*[:=]\s*["']?)[^\s"',;&}]{6,}/gi,
    `$1$2${MASK}`,
  ],
];

/**
 * Hides secret values before logs are persisted or streamed. It cannot detect a
 * value the application transforms (base64, split across lines, reversed).
 */
export function createRedactor(secrets: Iterable<string>): (line: string) => string {
  const needles = new Set<string>();
  for (const secret of secrets) {
    for (const candidate of [secret, ...secret.split(/\r?\n/), encodeURIComponent(secret)]) {
      const value = candidate.trim();
      if (value.length >= LIMITS.logs.minRedactableLength) needles.add(value);
    }
  }
  const ordered = [...needles].sort((a, b) => b.length - a.length);
  return (line) => {
    let result = line;
    for (const needle of ordered) result = result.replaceAll(needle, MASK);
    for (const [pattern, replacement] of PATTERNS) result = result.replace(pattern, replacement);
    return result;
  };
}

/* biome-ignore-start lint/suspicious/noControlCharactersInRegex: the point is to strip control bytes. */
const ANSI_SEQUENCES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])/g;
const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
/* biome-ignore-end lint/suspicious/noControlCharactersInRegex: end of control byte patterns. */

/** Application output is untrusted: drop escape sequences and control bytes. */
export function sanitizeLine(line: string): string {
  return line.replace(ANSI_SEQUENCES, '').replace(CONTROL_CHARS, '');
}

export function detectLevel(line: string): 'error' | 'warn' | 'info' | 'debug' | null {
  const json = /"level"\s*:\s*"(error|warn|warning|info|debug|fatal)"/i.exec(line);
  const word = json ?? /(?:^|[\s[])(ERROR|FATAL|WARN|WARNING|INFO|DEBUG)(?=[\s\]:]|$)/.exec(line);
  if (!word) return null;
  const level = word[1]!.toLowerCase();
  if (level === 'fatal') return 'error';
  if (level === 'warning') return 'warn';
  return level as 'error' | 'warn' | 'info' | 'debug';
}
