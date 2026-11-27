import { MessageCircle } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

const AdvisorContent = lazy(() =>
  import('../pages/AdvisorPage').then(({ AdvisorContent }) => ({ default: AdvisorContent })),
);

export function AdvisorWidget() {
  const [params, setParams] = useSearchParams();
  const linkedPlan = params.get('advisorPlan');
  const [opened, setOpened] = useState(false);
  const [visited, setVisited] = useState(false);
  const [selection, setSelection] = useState<{ conversation?: string; mealPlanId?: string }>({});
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!linkedPlan) return;
    setSelection({ mealPlanId: linkedPlan });
    setOpened(true);
    setVisited(true);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('advisorPlan');
        return next;
      },
      { replace: true, preventScrollReset: true },
    );
  }, [linkedPlan, setParams]);

  useEffect(() => {
    if (opened) panel.current?.focus();
  }, [opened]);

  const close = () => {
    setOpened(false);
    requestAnimationFrame(() => launcher.current?.focus());
  };

  return (
    <div className="advisor-widget">
      {visited && (
        <section
          ref={panel}
          id="advisor-widget-panel"
          role="dialog"
          aria-label="Doradca AI"
          tabIndex={-1}
          className="advisor-widget-panel"
          hidden={!opened}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
        >
          <Suspense
            fallback={
              <p className="advisor-feedback" role="status">
                Wczytuję czat…
              </p>
            }
          >
            <AdvisorContent close={close} selection={selection} onSelect={setSelection} />
          </Suspense>
        </section>
      )}
      <button
        ref={launcher}
        type="button"
        className="advisor-launcher"
        title="Otwórz doradcę AI"
        hidden={opened}
        aria-haspopup="dialog"
        aria-expanded={opened}
        aria-controls={visited ? 'advisor-widget-panel' : undefined}
        onClick={() => {
          if (opened) close();
          else {
            setVisited(true);
            setOpened(true);
          }
        }}
      >
        <MessageCircle size={21} aria-hidden="true" /> <span>Doradca AI</span>
      </button>
    </div>
  );
}
