/// <reference lib="dom" />
/**
 * T19: publish, read the logs, find a failure and go back, on a phone sized screen
 * and using only the keyboard.
 */
import { expect, type Locator, type Page, test } from '@playwright/test';
import { SETUP_TOKEN } from '../integration/api-client.ts';

const MAX_TABS = 80;
const DEPLOY_TIMEOUT = 180_000;

/** Reaches a control with Tab alone and checks that it sits inside the screen. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let step = 0; step < MAX_TABS; step += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
  const box = (await target.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
}

async function press(page: Page, target: Locator, key = 'Enter') {
  await tabTo(page, target);
  await page.keyboard.press(key);
}

async function type(page: Page, target: Locator, value: string) {
  await tabTo(page, target);
  await page.keyboard.type(value);
}

/** Nothing may be pushed past the edge of the screen. */
async function expectNoCut(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `conteúdo cortado em ${page.url()}`).toBeLessThanOrEqual(0);
}

async function publishVariant(page: Page, label: string) {
  const select = page.getByLabel('Versão do exemplo a publicar');
  await tabTo(page, select);
  // Typing the option name selects it, without opening the native list.
  await page.keyboard.type(label);
  await expect(select.locator('option:checked')).toHaveText(label);
  await press(page, page.getByRole('button', { name: 'Publicar', exact: true }));
  await page.waitForURL('**/deploys/*');
}

test('publicar, ler os logs, identificar a falha e reverter só com o teclado', async ({ page, request }) => {
  await test.step('criar a primeira conta', async () => {
    await page.goto('/cadastro');
    await type(page, page.getByLabel('Código de configuração'), SETUP_TOKEN);
    await type(page, page.getByLabel('Nome'), 'Pessoa de teste');
    await type(page, page.getByLabel('E-mail'), 'teclado@teste.local');
    await type(page, page.getByLabel('Senha'), 'Senha-de-teste-123');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/painel');
    await expectNoCut(page);
  });

  await test.step('criar um projeto', async () => {
    await press(page, page.getByRole('button', { name: 'Abrir menu' }));
    await press(
      page,
      page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Projetos' }),
    );
    await page.waitForURL('**/projetos');
    await press(page, page.getByRole('button', { name: 'Novo projeto' }).first());
    await type(page, page.getByLabel('Nome do projeto'), 'Arcade');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/projetos/*');
    await expectNoCut(page);
  });

  await test.step('publicar a API de exemplo', async () => {
    await press(page, page.getByRole('link', { name: 'Nova aplicação' }).first());
    await page.waitForURL('**/novo');
    await press(page, page.getByRole('radio', { name: /API de placar/ }), 'Space');
    await expectNoCut(page);
    const next = page.getByRole('button', { name: 'Continuar' });
    await press(page, next);
    await expectNoCut(page);
    await press(page, next);
    await press(page, next);
    await expectNoCut(page);
    await press(page, page.getByRole('button', { name: 'Publicar', exact: true }));
    await page.waitForURL('**/deploys/*');
    await expect(page.getByText('No ar', { exact: true })).toBeVisible({ timeout: DEPLOY_TIMEOUT });
    await expect(page.getByRole('log')).toContainText('API de placar v1 ouvindo');
    await expectNoCut(page);
  });

  const environmentLink = page.getByRole('link', { name: 'API de placar, produção' });
  let address = '';
  let environmentUrl = '';

  await test.step('publicar uma versão com defeito e identificar a falha', async () => {
    await press(page, environmentLink);
    await page.waitForURL('**/ambientes/*');
    address = (await page.getByRole('link', { name: /^http:\/\/127\.0\.0\.1:/ }).textContent())!.trim();
    environmentUrl = page.url().split('?')[0]!;
    await publishVariant(page, 'Falha de prontidão');
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'A versão anterior continua ativa',
      {
        timeout: DEPLOY_TIMEOUT,
      },
    );
    await expect(page.getByText('Falhou', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('log')).toContainText('/healthz');
    await expectNoCut(page);
    expect((await (await request.get(`${address}/versao`)).text()).trim()).toBe('v1');
  });

  await test.step('publicar a v2 e reverter para a primeira versão', async () => {
    await press(page, environmentLink);
    await page.waitForURL('**/ambientes/*');
    await publishVariant(page, 'v2');
    await expect(page.getByText('No ar', { exact: true })).toBeVisible({ timeout: DEPLOY_TIMEOUT });
    expect((await (await request.get(`${address}/versao`)).text()).trim()).toBe('v2');

    await press(page, environmentLink);
    await press(
      page,
      page.getByRole('navigation', { name: 'Seções do serviço' }).getByRole('link', { name: 'Deploys' }),
    );
    await press(page, page.getByRole('button', { name: 'Reverter para #1' }));
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('A imagem guardada é reutilizada');
    await expectNoCut(page);
    await press(page, dialog.getByRole('button', { name: 'Reverter para #1' }));
    await page.waitForURL('**/deploys/*');
    await expect(page.getByText('No ar', { exact: true })).toBeVisible({ timeout: DEPLOY_TIMEOUT });
    expect((await (await request.get(`${address}/versao`)).text()).trim()).toBe('v1');
    await expectNoCut(page);
  });

  await test.step('a seção aberta aparece na faixa de abas', async () => {
    await page.goto(`${environmentUrl}?aba=config`);
    const current = page
      .getByRole('navigation', { name: 'Seções do serviço' })
      .getByRole('link', { name: 'Configurações' });
    await expect(current).toBeInViewport({ ratio: 0.99 });
  });

  await test.step('acompanhar consumo e atividade na visão geral', async () => {
    await page.goto('/painel');
    await expect(page.getByRole('heading', { name: 'Consumo do plano' })).toBeVisible();
    await expect(page.getByRole('meter', { name: 'Serviços' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Atividade recente' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('link', { name: 'Nova aplicação' })).toBeVisible();
    await expectNoCut(page);
  });

  await test.step('buscar um projeto e ver quem responde por ele', async () => {
    await page.goto('/projetos');
    await expect(page.getByRole('main')).toContainText('Pessoa de teste');
    const search = page.getByRole('searchbox', { name: 'Buscar projeto' });
    await type(page, search, 'nada parecido');
    await expect(page.getByText('Nenhum projeto corresponde')).toBeVisible();
    await search.fill('arc');
    await expect(page.getByRole('main').getByRole('link', { name: /Arcade/ })).toBeVisible();
    await expectNoCut(page);
  });

  await test.step('filtrar os logs por período e comparar versões', async () => {
    await page.goto(`${environmentUrl}?aba=logs`);
    await page.getByLabel('Período').selectOption({ label: 'Últimos 15 minutos' });
    await expect(page.getByRole('log')).toContainText('ouvindo');
    await expectNoCut(page);
    await page.goto(`${environmentUrl}?aba=deploys`);
    await expect(page.getByRole('main')).toContainText('as 5 anteriores');
    await press(page, page.getByLabel('Selecionar publicação 1'), 'Space');
    await press(page, page.getByLabel('Selecionar publicação 3'), 'Space');
    await press(page, page.getByRole('button', { name: 'Comparar' }));
    const comparison = page.getByRole('dialog');
    await expect(comparison).toContainText('Tempo de build');
    await expect(comparison).toContainText('CPU média no ar');
    await expectNoCut(page);
  });
});
