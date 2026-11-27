import Handlebars from 'handlebars';
import { z } from 'zod';

const name = z.string().min(1).max(200);
const link = z.url().refine((value) => {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
});
const base = z.object({ firstName: name.default('Użytkowniku') }).strict();
const order = base.extend({ orderId: z.uuid() });
const paid = order.extend({ amount: z.number().int().nonnegative(), currency: z.literal('PLN') });

// All sources are application-owned. Variable values never become template source.
const definitions = {
  WELCOME: {
    schema: base,
    subject: 'Witaj w NutriPlan',
    body: 'Twoje konto jest gotowe. Możesz uzupełnić profil i zaplanować posiłki.',
  },
  EMAIL_VERIFICATION: {
    schema: base.extend({ actionUrl: link }),
    subject: 'NutriPlan - potwierdź adres e-mail',
    body: 'Potwierdź swój adres e-mail, korzystając z poniższego linku.',
    action: 'Potwierdź adres e-mail',
  },
  PASSWORD_RESET: {
    schema: base.extend({ actionUrl: link }),
    subject: 'NutriPlan - reset hasła',
    body: 'Aby ustawić nowe hasło, otwórz poniższy link (ważny 30 minut). Jeśli nie prosisz o reset, zignoruj wiadomość.',
    action: 'Ustaw nowe hasło',
  },
  PASSWORD_CHANGED: {
    schema: base,
    subject: 'NutriPlan - hasło zmienione',
    body: 'Hasło konta zostało zmienione. Dotychczasowe sesje odświeżania zostały unieważnione.',
  },
  ACCOUNT_LOCKED: {
    schema: base,
    subject: 'NutriPlan - czasowa blokada konta',
    body: 'Po wielu nieudanych próbach logowania konto zablokowano na 30 minut. Możesz skorzystać z resetu hasła.',
  },
  ORDER_CONFIRMATION: {
    schema: order,
    subject: 'NutriPlan - zamówienie przyjęte',
    body: 'Przyjęliśmy zamówienie {{orderId}}. Oczekuje ono na płatność. Potwierdzenie wpłaty otrzymasz osobno.',
  },
  PAYMENT_SUCCESS: {
    schema: paid,
    subject: 'NutriPlan - płatność otrzymana',
    body: 'Otrzymaliśmy płatność {{amountLabel}} za zamówienie {{orderId}}. Aktualny status realizacji sprawdzisz w aplikacji.',
  },
  PAYMENT_FAILED: {
    schema: order,
    subject: 'NutriPlan - nieudana próba płatności',
    body: 'Próba płatności za zamówienie {{orderId}} nie powiodła się. Możesz ponowić płatność, jeśli sesja pozostaje aktywna. Ta wiadomość nie oznacza anulowania zamówienia.',
  },
  PAYMENT_EXPIRED: {
    schema: order,
    subject: 'NutriPlan - sesja płatności wygasła',
    body: 'Sesja płatności za zamówienie {{orderId}} wygasła. Aktualny status zamówienia sprawdzisz w aplikacji.',
  },
  ORDER_CANCELLED: {
    schema: order,
    subject: 'NutriPlan - zamówienie anulowane',
    body: 'Zamówienie {{orderId}} zostało anulowane. Aktualny status i szczegóły znajdziesz w aplikacji.',
  },
  SUBSCRIPTION_RENEWAL_REMINDER: {
    schema: base.extend({ renewalDate: z.string().min(1).max(80), weekStart: z.iso.date() }),
    subject: 'NutriPlan - przypomnienie o odnowieniu subskrypcji',
    body: 'Jeśli Twoja subskrypcja pozostanie aktywna, odnowienie jest zaplanowane na {{renewalDate}} (czas polski). Plan obejmie tydzień od {{weekStart}}. Status subskrypcji sprawdzisz w aplikacji.',
  },
  REFUND_PROCESSED: {
    schema: paid,
    subject: 'NutriPlan - zwrot płatności',
    body: 'Zlecono zwrot {{amountLabel}} za zamówienie {{orderId}}. Termin zaksięgowania zależy od operatora płatności i banku.',
  },
  DELIVERY_TOMORROW: {
    schema: order.extend({ deliveryDate: z.iso.date() }),
    subject: 'NutriPlan - zaplanowana dostawa',
    body: 'Dostawa zamówienia {{orderId}} jest zaplanowana na {{deliveryDate}}. Szczegóły znajdziesz w aplikacji.',
  },
  DELIVERY_REMINDER: {
    schema: order.extend({ deliveryDate: z.iso.date() }),
    subject: 'NutriPlan - przypomnienie o jutrzejszej dostawie',
    body: 'Jutro ({{deliveryDate}}) dostarczymy zamówienie {{orderId}}. Status i przewidywaną godzinę znajdziesz w aplikacji.',
  },
  DELIVERY_COMPLETED: {
    schema: order.extend({ deliveryDate: z.iso.date() }),
    subject: 'NutriPlan - dostawa zrealizowana',
    body: 'Potwierdzono dostawę zamówienia {{orderId}} na dzień {{deliveryDate}}. Smacznego!',
  },
  MEAL_PLAN_READY: {
    schema: base.extend({ mealPlanId: z.uuid() }),
    subject: 'NutriPlan - jadłospis gotowy',
    body: 'Twój jadłospis {{mealPlanId}} jest gotowy. Otwórz aplikację, aby sprawdzić posiłki i szczegóły planu.',
  },
  MARKETING_UPDATE: {
    schema: base.extend({ unsubscribeUrl: link }),
    subject: 'Nowości NutriPlan',
    body: 'Sprawdź aktualne menu i nowości w NutriPlan.',
  },
} as const;

export const templateNames = Object.keys(definitions) as (keyof typeof definitions)[];
export type TemplateName = keyof typeof definitions;
const criticalTemplates: readonly TemplateName[] = [
  'PASSWORD_RESET',
  'PAYMENT_SUCCESS',
  'PAYMENT_FAILED',
  'PAYMENT_EXPIRED',
  'REFUND_PROCESSED',
];

export function isCriticalTemplate(template: TemplateName | undefined) {
  return template !== undefined && criticalTemplates.includes(template);
}

export function legacyCriticalTemplate(subject: string) {
  return criticalTemplates.find((template) => definitions[template].subject === subject);
}

export const templateNameSchema = z.enum(templateNames as [TemplateName, ...TemplateName[]]);
const engine = Handlebars.create();
const header =
  '<!doctype html><html lang="pl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="font-family:Arial,sans-serif;color:#17372d;background:#f5f7f6;padding:24px"><main style="max-width:600px;margin:auto;background:#fff;padding:24px"><header><strong style="font-size:24px">NutriPlan</strong></header><h1 style="font-size:20px">{{subject}}</h1><p>Cześć, {{firstName}}!</p>';
const footer =
  '<footer style="border-top:1px solid #ddd;margin-top:24px;padding-top:16px;font-size:12px">NutriPlan - wiadomość transakcyjna dotycząca Twojego konta lub usługi.</footer></main></body></html>';
const marketingFooter =
  '<footer><a href="{{unsubscribeUrl}}">Wypisz się z wiadomości o nowościach</a></footer></main></body></html>';
const compiled = new Map(
  templateNames.map((key) => {
    const definition = definitions[key];
    const action = 'action' in definition ? definition.action : undefined;
    return [
      key,
      {
        html: engine.compile(
          header +
            `<p>${definition.body}</p>` +
            (action
              ? `<p><a href="{{actionUrl}}">${action}</a></p><p>Możesz też skopiować link: {{actionUrl}}</p>`
              : '') +
            (key === 'MARKETING_UPDATE' ? marketingFooter : footer),
          { strict: true },
        ),
        text: engine.compile(
          `{{subject}}\n\nCześć, {{firstName}}!\n\n${definition.body}` +
            (action ? `\n\n${action}:\n{{actionUrl}}` : '') +
            (key === 'MARKETING_UPDATE'
              ? '\n\nWypisz się z wiadomości o nowościach:\n{{unsubscribeUrl}}'
              : '\n\nNutriPlan - wiadomość transakcyjna dotycząca Twojego konta lub usługi.'),
          { strict: true, noEscape: true },
        ),
      },
    ];
  }),
);

export function renderTemplate(template: TemplateName, data: unknown) {
  const definition = definitions[template];
  const parsed = definition.schema.parse(data);
  const context = {
    ...parsed,
    subject: definition.subject,
    ...('amount' in parsed && 'currency' in parsed
      ? {
          amountLabel: new Intl.NumberFormat('pl-PL', {
            style: 'currency',
            currency: String(parsed.currency),
          }).format(Number(parsed.amount) / 100),
        }
      : {}),
  };
  const renderer = compiled.get(template)!;
  return {
    subject: definition.subject,
    html: renderer.html(context),
    text: renderer.text(context),
  };
}

// Preview contains only synthetic data, never real credentials, addresses or tokens.
export function previewTemplate(template: TemplateName) {
  const sample = {
    firstName: 'Jan',
    orderId: '00000000-0000-4000-8000-000000000001',
    mealPlanId: '00000000-0000-4000-8000-000000000002',
    amount: 35000,
    currency: 'PLN',
    deliveryDate: '2030-01-15',
    renewalDate: '18 stycznia 2030 o 01:00',
    weekStart: '2030-01-21',
    actionUrl: 'http://localhost:5173/reset-password#token=EXAMPLE',
    unsubscribeUrl: 'http://localhost:5173/notification-preferences/unsubscribe#token=EXAMPLE',
  };
  // Select fields declared by this template, keeping runtime input strict.
  const data = Object.fromEntries(
    Object.keys(definitions[template].schema.shape).map((key) => [
      key,
      sample[key as keyof typeof sample],
    ]),
  );
  return renderTemplate(template, data);
}
