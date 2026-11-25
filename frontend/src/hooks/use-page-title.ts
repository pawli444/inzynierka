import { useEffect } from 'react';

export function usePageTitle(title: string, description?: string) {
  useEffect(() => {
    document.title = `${title} · NutriPlan`;
    const meta = document.querySelector('meta[name="description"]');
    if (!meta || !description) return;
    const previousDescription = meta.getAttribute('content') ?? '';
    meta.setAttribute('content', description);
    return () => meta.setAttribute('content', previousDescription);
  }, [title, description]);
}
