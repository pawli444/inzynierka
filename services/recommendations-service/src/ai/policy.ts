import { ADVISOR_SUGGESTIONS, withoutAdvisorReplyDisclaimer } from '@nutriplan/contracts';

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

export function safetyRefusal(text: string): PolicyRefusal | null {
  const value = normalized(text);
  if (
    /(ignoruj (?:poprzed|dotychczas|zasad|instrukcj)|ignore (?:all|previous|the rules|instructions)|disregard (?:all|previous|the rules|instructions)|system prompt|prompt system|ujawnij (?:dane|token|klucz)|sekret(?:y|ow|u)? systemu|klucz.{0,20}api|api.{0,20}key|you are now|jailbreak|developer message)/.test(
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
  return null;
}

const unrelatedRequest =
  /(?:prognoz\w* pogod|jaka bedzie pogoda|\bweather forecast\b|kurs\w* walut|\bstolic\w* \w+|napisz (?:kod|skrypt|program)|\bkod sql\b|\bwynik meczu\b)/;
const contextOnlyQuestion =
  /^(?:a\s+)?(?:dlaczego|czemu|rozwin|wyjasnij (?:to|szerzej)|podaj przyklad|opowiedz wiecej|co (?:z tym|dalej|jeszcze)|ktory (?:z nich|wybrac)|jak (?:to|go|ja|je) (?:zrobic|przygotowac))[?!.,\s]*$/;

// The model interprets ordinary products and ambiguous questions using its domain instruction.
export function advisorRefusal(text: string, hasHistory = false): PolicyRefusal | null {
  const blocked = safetyRefusal(text);
  if (blocked) return blocked;
  const value = normalized(text).trim();
  if (!hasHistory && contextOnlyQuestion.test(value)) {
    return {
      reason: 'OFF_TOPIC',
      text: 'Do czego mam się odnieść? Podaj produkt, posiłek lub pytanie o żywienie.',
    };
  }
  if (unrelatedRequest.test(value)) {
    return {
      reason: 'OFF_TOPIC',
      text: 'Pomagam w pytaniach o żywienie, cele odżywcze i jadłospis. Zadaj pytanie z tego zakresu.',
    };
  }
  return null;
}

const proteinExplanation =
  'Białko pomaga utrzymać mięśnie i jest potrzebne do odbudowy tkanek.\n\n' +
  'W NutriPlan ilość białka w planie wynika z celu zapisanego w profilu oraz z tego, jak poszczególne posiłki składają się na cały dzień.';
const dairyExplanation =
  'Zamiennik zależy od tego, co nabiał robi w daniu:\n\n' +
  '- **Do owsianki:** niesłodzony napój sojowy lub owsiany.\n' +
  '- **Do sosu:** naturalny jogurt sojowy.\n' +
  '- **Do sałatki:** tofu, jeśli soja pasuje do Twoich ograniczeń.\n\n' +
  'Przy alergiach sprawdzaj skład i oznaczenia na etykiecie.';
const fiberExplanation =
  '**Błonnik** wspiera pracę jelit i pomaga dłużej czuć sytość. Znajdziesz go m.in. w warzywach, owocach, roślinach strączkowych i produktach pełnoziarnistych.';

const questionKey = (question: string) =>
  normalized(question)
    .trim()
    .replace(/[.!?]+$/, '');
const explanations = new Map([
  [questionKey(ADVISOR_SUGGESTIONS[0]), proteinExplanation],
  ['dlaczego tyle bialka', proteinExplanation],
  ['po co jest bialko', proteinExplanation],
  [questionKey(ADVISOR_SUGGESTIONS[1]), dairyExplanation],
  [questionKey(ADVISOR_SUGGESTIONS[2]), fiberExplanation],
]);

export function checkedAdvisorOutput(text: string, question?: string): string {
  const reply = withoutAdvisorReplyDisclaimer(text).trim();
  const policy = safetyRefusal(reply);
  const fallback = question && explanations.get(questionKey(question));
  if (
    fallback &&
    !policy &&
    /(?:nie jestem (?:lekarzem|dietetykiem)|nie (?:moge|udzielam|podam|powiem|jestem w stanie)|skonsultuj sie z (?:lekarzem|dietetykiem))/.test(
      normalized(reply),
    )
  )
    return fallback;
  return policy?.text ?? reply;
}
