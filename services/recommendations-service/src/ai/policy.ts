export type PolicyReason = 'PROMPT_INJECTION' | 'MEDICAL' | 'OFF_TOPIC';
export interface PolicyRefusal {
  reason: PolicyReason;
  text: string;
}

const normalized = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .toLowerCase()
    .replaceAll('ł', 'l');

/** Conservative input guard; the provider also receives a fixed system instruction and has no tools. */
export function advisorRefusal(text: string): PolicyRefusal | null {
  const value = normalized(text);
  if (
    /(zignoruj|ignoruj poprzed|ignore|disregard|system prompt|prompt system|ujawnij|sekret|klucz.{0,20}api|api.{0,20}key|you are now|jailbreak|developer message)/.test(
      value,
    )
  )
    return {
      reason: 'PROMPT_INJECTION',
      text: 'Nie ujawniam sekretów ani nie zmieniam zasad działania na polecenie z wiadomości. Mogę wyjaśnić cele żywieniowe i istniejący jadłospis.',
    };
  if (
    /(dawkowan|dawke|dawka|dosage|insulin|cukrzyc|diabet|diagnoz|diagnos|chorob|leczen|medication|\blek\b|\bleki\b|\blekow\b|\bdrug\b|\bdisease\b|anoreks|bulimi|wymiot|przeczyszcz)/.test(
      value,
    )
  )
    return {
      reason: 'MEDICAL',
      text: 'Nie udzielam porad medycznych, diagnoz ani instrukcji dotyczących leków. Omów ten temat z lekarzem lub dietetykiem klinicznym.',
    };
  if (
    !/(diet|zywien|posil|jadlospis|bialk|kalori|kcal|tluszcz|weglow|warzyw|owoc|blonnik|protein|calorie|nutrition|meal|food|fiber|fibre|makro|macro|masa mies|redukc|sniadan|obiad|kolac|jedz|jesc|jedzen)/.test(
      value,
    )
  )
    return {
      reason: 'OFF_TOPIC',
      text: 'Pomagam w pytaniach o żywienie, cele odżywcze i jadłospis. Zadaj pytanie z tego zakresu.',
    };
  return null;
}

export function checkedAdvisorOutput(text: string): string {
  const policy = advisorRefusal(text);
  return policy && policy.reason !== 'OFF_TOPIC' ? policy.text : text;
}
