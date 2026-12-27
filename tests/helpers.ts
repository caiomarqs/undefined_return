import type { Page } from '@playwright/test';

/** Junta tudo que o navegador reclamar. No fim do teste, a lista precisa estar vazia. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // Sem internet no ambiente de teste, a fonte do Google falha, e o site segue com a do sistema.
    if (message.type() === 'error' && !message.location().url.includes('fonts.g')) errors.push(message.text());
  });
  return errors;
}

export async function drawGesture(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width * 0.25, height * 0.5);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(width * (0.25 + 0.04 * i), height * (0.5 + 0.12 * Math.sin(i / 2)));
  }
  await page.mouse.up();
}
