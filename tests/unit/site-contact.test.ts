import { describe, expect, it } from 'vitest';
import { contactLink } from '../../apps/web/site/contact.ts';

describe('link do botão de interesse', () => {
  it.each([
    'https://wa.me/5511999999999',
    'https://wa.me/5511999999999?text=Quero%20saber%20mais',
    'mailto:contato@exemplo.com.br',
    'https://forms.exemplo.com/oxcloud',
  ])('aceita %s', (address) => {
    expect(contactLink(address)).toBe(address);
  });

  it.each([
    ['ausente', undefined],
    ['vazio', '   '],
    ['sem https', 'http://exemplo.com'],
    ['script', 'javascript:alert(1)'],
    ['só o número', '11999999999'],
    ['exemplo copiado sem trocar', 'https://wa.me/55DDNUMERO'],
    ['mailto sem endereço', 'mailto:'],
  ])('recusa valor %s', (_, address) => {
    expect(() => contactLink(address)).toThrow(/SITE_CONTACT_URL/);
  });
});
