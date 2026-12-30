/** Error with a stable code and a message safe to show to the user. */
export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export const notFound = (what = 'Recurso') => new DomainError('NOT_FOUND', `${what} não encontrado.`, 404);

export const forbidden = (message = 'Sua função não permite esta ação.') =>
  new DomainError('FORBIDDEN', message, 403);

export const invalid = (message: string, field?: string) =>
  new DomainError('VALIDATION', message, 422, field);
