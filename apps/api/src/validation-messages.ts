/** What a person reads when a request has the wrong shape, in Brazilian Portuguese. */
import { z } from 'zod';

type Issue = Parameters<z.core.$ZodErrorMap>[0];

function bound(issue: Issue, limit: number | bigint, side: 'min' | 'max'): string {
  const least = side === 'min';
  if (issue.origin === 'string') return `Use ${least ? 'pelo menos' : 'no máximo'} ${limit} caracteres.`;
  if (issue.origin === 'array') return `Envie ${least ? 'pelo menos' : 'no máximo'} ${limit} itens.`;
  return `O valor ${least ? 'mínimo' : 'máximo'} é ${limit}.`;
}

/** Messages written next to a schema still win over these. */
function describe(issue: Issue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined ? 'Preencha este campo.' : 'O tipo deste valor não é aceito.';
    case 'too_small':
      return bound(issue, issue.minimum, 'min');
    case 'too_big':
      return bound(issue, issue.maximum, 'max');
    case 'invalid_format':
      return issue.format === 'email' ? 'Informe um e-mail válido.' : 'O formato deste valor não é aceito.';
    case 'invalid_value':
      return 'Escolha um dos valores permitidos.';
    case 'unrecognized_keys':
      return 'Há campos que este pedido não aceita.';
    default:
      return 'Dados inválidos.';
  }
}

export function useValidationMessages(): void {
  z.config({ localeError: describe });
}
