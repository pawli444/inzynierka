import { afterEach, expect, it } from 'vitest';
import { emptyWeekDraft, loadWeekDraft, storeWeekDraft, weekDraftStorageKey } from './week-draft';

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
});

it('migrates a tab-only selection and restores it only for its owner', () => {
  const draft = emptyWeekDraft();
  draft.days[1].LUNCH = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Risotto',
    pricePln: 1600,
    calories: 510,
  };
  const key = weekDraftStorageKey('client-a');
  sessionStorage.setItem(key, JSON.stringify(draft));
  expect(loadWeekDraft('client-a')).toEqual(draft);
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(loadWeekDraft('client-b').days[1].LUNCH).toBeUndefined();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft);
  storeWeekDraft('client-a', null);
  expect(loadWeekDraft('client-a').days[1].LUNCH).toBeUndefined();
});

it('recovers a valid legacy week when the persistent copy cannot be parsed', () => {
  const key = weekDraftStorageKey('client');
  const draft = { ...emptyWeekDraft(), start: '2026-12-21' };
  localStorage.setItem(key, 'broken');
  sessionStorage.setItem(key, JSON.stringify(draft));
  expect(loadWeekDraft('client')).toEqual(draft);
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(draft);
});
