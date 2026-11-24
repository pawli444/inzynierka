import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { readBrowserContext } from '../../scripts/e2e/context';

const fixture = readBrowserContext();

test.beforeEach(async ({ context }) => {
  // All application calls remain real. Only the hosted external Stripe page is replaced.
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://localhost:8443') return route.continue();
    if (url.origin === fixture.rehearsal?.inboxUrl) return route.continue();
    if (url.href === 'https://checkout.stripe.com/c/pay/system-fixture')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<html lang="pl"><title>Testowa płatność</title><body><h1>Lokalny Stripe — płatność testowa</h1><p>Ten formularz nie obciąża karty.</p><button>Zapłać testowo</button></body></html>',
      });
    throw new Error(`Unexpected external browser request: ${url.origin}`);
  });
});

async function login(page: Page, email: string, password: string) {
  await page.getByLabel('Adres e-mail', { exact: true }).fill(email);
  await page.getByLabel('Hasło', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Zaloguj się', exact: true }).click();
  await expect(page).toHaveURL(/\/account$/);
}

async function generatePlan(page: Page) {
  const email = `client-${randomUUID()}@example.test`,
    password = `Plan-${randomUUID()}Aa1!`,
    weekStart = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  await test.step('Rejestracja i logowanie przez formularze', async () => {
    await page.goto('/register');
    await page.getByLabel('Imię', { exact: true }).fill('Anna');
    await page.getByLabel('Nazwisko', { exact: true }).fill('Testowa');
    await page.getByLabel('Adres e-mail', { exact: true }).fill(email);
    await page.getByLabel('Hasło', { exact: true }).fill(password);
    await page.getByLabel('Powtórz hasło', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Utwórz konto', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await login(page, email, password);
  });
  await test.step('Cztery kroki profilu żywieniowego', async () => {
    await page.goto('/profile');
    await page.getByLabel('Płeć do obliczeń').selectOption('MALE');
    await page.getByLabel('Data urodzenia').fill('1995-06-15');
    await page.getByLabel('Wzrost (cm)', { exact: true }).fill('180');
    await page.getByLabel('Waga (kg)', { exact: true }).fill('80');
    await page.getByRole('button', { name: 'Dalej', exact: true }).click();
    await page.getByLabel('Twoja aktywność').selectOption('MODERATE');
    await page.getByRole('button', { name: 'Dalej', exact: true }).click();
    await page.getByLabel('Twój cel', { exact: true }).selectOption('MAINTENANCE');
    await page.getByLabel('Budżet tygodniowy (zł)').fill('700');
    await page.getByRole('button', { name: 'Dalej', exact: true }).click();
    await page.getByRole('button', { name: 'Zapisz profil', exact: true }).click();
    await expect(page.getByText('Zapisano profil i restrykcje.', { exact: false })).toBeVisible();
  });
  await test.step('Generowanie i odczyt siedmiu dni po pięć posiłków', async () => {
    await page.goto('/meal-plan');
    await page.getByLabel('Pierwszy dzień planu').fill(weekStart);
    const [generation] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/v1/meal-plans/generate')),
      page.getByRole('button', { name: 'Generuj nowy plan', exact: true }).click(),
    ]);
    expect(generation.status()).toBe(201);
    if (fixture.rehearsal)
      expect((await generation.json()).data).toMatchObject({
        algorithm: 'GENETIC',
        feasible: true,
      });
    const week = page.getByRole('region', { name: 'Jadłospis na siedem dni' });
    await expect(week).toBeVisible({ timeout: 25000 });
    await expect(week.getByRole('article')).toHaveCount(7);
    await expect(week.getByRole('listitem')).toHaveCount(35);
    await expect(
      page.getByRole('button', { name: 'Akceptuję jadłospis', exact: true }),
    ).toBeEnabled();
    // A reload also proves that the displayed plan was persisted, including auth restoration.
    await page.reload();
    await expect(week.getByRole('listitem')).toHaveCount(35);
  });
  return weekStart;
}

test('Klient: rejestracja → profil → generowanie → zapisany plan', async ({ page }) => {
  await generatePlan(page);
});

test('Klient: plan → zamówienie → lokalny Stripe → potwierdzenie', async ({ page }) => {
  const weekStart = await generatePlan(page);
  const planUrl = page.url();
  const rehearsal = fixture.rehearsal;
  if (rehearsal)
    await test.step('Administrator wybiera MILP bez restartu, a klient rozmawia o planie', async () => {
      const override = await fetch(fixture.controlUrl + '/milp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fixture.controlToken}`,
        },
        body: JSON.stringify({ weekStart }),
      });
      expect(override.status).toBe(200);
      const result = await override.json();
      expect(result).toEqual({ algorithm: 'MILP', feasible: true, attempted: 'MILP' });
      await test.info().attach('Algorytmy', {
        body: JSON.stringify({ clientDefault: 'GENETIC', administratorRequest: result }, null, 2),
        contentType: 'application/json',
      });
      // Keep the actual API result visible long enough to read in the recording.
      await page.evaluate(async (result) => {
        const output = document.createElement('pre');
        output.textContent = `Dowód z API · GA domyślnie dla klienta\nŻądanie administratora\n${JSON.stringify(result, null, 2)}`;
        output.style.cssText =
          'position:fixed;top:1rem;right:1rem;z-index:1000;background:#102b2d;color:white;padding:1.5rem;border-radius:8px;font-size:18px';
        document.body.append(output);
        await new Promise((done) => setTimeout(done, 1750));
        output.remove();
      }, result);
      await page.getByRole('link', { name: 'Omów ten jadłospis z doradcą AI' }).click();
      await page.getByRole('checkbox', { name: /Akceptuję przekazanie wiadomości/ }).check();
      await page.getByRole('button', { name: 'Rozpocznij rozmowę', exact: true }).click();
      await page.getByLabel('Twoja wiadomość').fill('Dlaczego mam jeść tyle białka?');
      await page.getByRole('button', { name: 'Wyślij wiadomość', exact: true }).click();
      await expect(page.getByRole('list', { name: 'Wiadomości rozmowy' })).toContainText(
        'Uwzględniaj różnorodne warzywa w jadłospisie.',
      );
      await page.waitForTimeout(1750);
      await page.goto(planUrl);
    });
  await page.getByRole('button', { name: 'Akceptuję jadłospis', exact: true }).click();
  await page.getByRole('link', { name: 'Przejdź do zamówienia', exact: true }).click();
  await page.getByText('Dodaj nowy adres', { exact: true }).click();
  await page.getByLabel('Ulica i numer', { exact: true }).fill('Testowa 1');
  await page.getByLabel('Kod pocztowy', { exact: true }).fill('00-001');
  await page.getByLabel('Miejscowość', { exact: true }).fill('Warszawa');
  await page.getByRole('button', { name: 'Zapisz adres', exact: true }).click();
  await expect(page.getByLabel('Adres dostawy', { exact: true })).not.toHaveValue('');
  await page.getByLabel('Akceptuję regulamin wersji demonstracyjnej', { exact: true }).check();
  const [orderResponse] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith('/api/v1/orders') && r.request().method() === 'POST' && r.status() === 201,
    ),
    page.getByRole('button', { name: 'Utwórz zamówienie', exact: true }).click(),
  ]);
  const order = (await orderResponse.json()).data;
  expect(order.status).toBe('PENDING_PAYMENT');
  expect(order.totalPln).toBe(35000);
  // Opening the saved order remounts checkout; confirm terms for the payment step too.
  await page.getByLabel('Akceptuję regulamin wersji demonstracyjnej', { exact: true }).check();
  await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/v1/payments/checkout') && r.status() === 201,
    ),
    page.getByRole('button', { name: 'Zapłać w Stripe', exact: true }).click(),
  ]);
  await expect(
    page.getByRole('heading', { name: 'Lokalny Stripe — płatność testowa' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Zapłać testowo', exact: true }).click();
  const paid = await fetch(fixture.controlUrl + '/pay', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${fixture.controlToken}`,
    },
    body: JSON.stringify({ orderId: order.id }),
  });
  expect(paid.status).toBe(200);
  await page.goto(`/orders/success?orderId=${order.id}`);
  await expect(page.getByText('Płatność potwierdzona.', { exact: true })).toBeVisible({
    timeout: 45000,
  });
  await expect(page.getByText('Potwierdzone', { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole('link', { name: 'Szczegóły zamówienia', exact: true }).click();
  await expect(page.getByText(order.orderNumber, { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Testowa 1', { exact: false }).first()).toBeVisible();
  if (rehearsal)
    await test.step('Wiadomość w Mailpit i trasa dla dostawy opłaconego zamówienia', async () => {
      await page.goto(rehearsal.inboxUrl);
      await page
        .locator('b')
        .filter({ hasText: /^NutriPlan — płatność otrzymana$/ })
        .click({ timeout: 30000 });
      await expect(
        page.getByRole('strong').filter({ hasText: /^NutriPlan — płatność otrzymana$/ }),
      ).toBeVisible();
      await page.waitForTimeout(1750);
      await expect
        .poll(async () => {
          const seed = await fetch(fixture.controlUrl + '/seed-route', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${fixture.controlToken}`,
            },
            body: JSON.stringify({ orderId: order.id }),
          });
          return seed.status;
        })
        .toBe(204);
      await page.context().clearCookies();
      await page.goto('/login');
      await login(page, fixture.admin.email, fixture.admin.password);
      await page.goto('/admin/routes');
      await page.getByLabel('Dzień dostaw (UTC)').fill(weekStart);
      await page.getByLabel('Kurier', { exact: true }).selectOption(rehearsal.courierId);
      const button = page.getByRole('button', { name: 'Wygeneruj trasę', exact: true });
      await expect(button).toBeEnabled({ timeout: 35000 });
      const [saved] = await Promise.all([
        page.waitForResponse((response) =>
          response.url().endsWith('/api/v1/admin/routes/generate'),
        ),
        button.click(),
      ]);
      expect(saved.status()).toBe(201);
      const route = (await saved.json()).data;
      expect(route.stops).toHaveLength(1);
      expect(route.stops[0].orderId).toBe(order.id);
      expect(route.stops[0].estimatedAt).toBeTruthy();
      await expect(
        page.getByRole('heading', { name: 'Trasa zapisana', exact: true }),
      ).toBeVisible();
      await page.waitForTimeout(1750);
    });
});

test('Administrator: logowanie → dodanie posiłku → menu klienta', async ({ page }) => {
  await page.goto('/login');
  await login(page, fixture.admin.email, fixture.admin.password);
  await page.goto('/admin/menu');
  await page.getByRole('button', { name: 'Dodaj posiłek', exact: true }).click();
  const name = `Posiłek E2E ${randomUUID().slice(0, 8)}`;
  await page.getByLabel('Nazwa', { exact: true }).fill(name);
  await page.getByLabel('Slug (unikalny adres)').fill('e2e-' + randomUUID());
  await page
    .getByLabel('Opis', { exact: true })
    .fill('Posiłek dodany w przeglądarce przez administratora.');
  await page.getByLabel('Kategoria', { exact: true }).selectOption('LUNCH');
  await page.getByLabel('Cena (zł)', { exact: true }).fill('12.34');
  await page.getByLabel('Składnik 1', { exact: true }).selectOption('system-base');
  await page.getByLabel('Gramatura 1 (g)', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Zapisz posiłek', exact: true }).click();
  await expect(page.getByText('Posiłek zapisany.', { exact: false })).toBeVisible();
  // Anonymous context proves availability through the public catalogue, with no admin cache.
  await page.context().clearCookies();
  await page.goto(`/menu?q=${encodeURIComponent(name)}`);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(page.getByText('12,34', { exact: false }).first()).toBeVisible();
});
