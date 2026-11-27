export const ADVISOR_SUGGESTIONS = [
  'Dlaczego mam jeść tyle białka?',
  'Czym zastąpić nabiał w posiłkach?',
  'Jaką rolę pełni błonnik w diecie?',
] as const;

export const ADVISOR_REPLY_DISCLAIMER = 'Ta odpowiedź nie zastępuje porady lekarskiej.';

export function withoutAdvisorReplyDisclaimer(content: string) {
  const suffix = `\n\n${ADVISOR_REPLY_DISCLAIMER}`;
  let text = content.trimEnd();
  while (text.endsWith(suffix)) text = text.slice(0, -suffix.length).trimEnd();
  return text;
}
