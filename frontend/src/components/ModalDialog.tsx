import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';

function isBackdrop({ target, currentTarget, clientX, clientY }: MouseEvent<HTMLDialogElement>) {
  if (target !== currentTarget) return false;
  const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
  return clientX < left || clientX >= right || clientY < top || clientY >= bottom;
}

export function ModalDialog({
  titleId,
  close,
  busy = false,
  children,
}: {
  titleId: string;
  close: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const startedOnBackdrop = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    const focused = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="meal-dialog"
      aria-labelledby={titleId}
      onPointerDown={(event) => {
        startedOnBackdrop.current = !busy && event.button === 0 && isBackdrop(event);
      }}
      onPointerCancel={() => {
        startedOnBackdrop.current = false;
      }}
      onClick={(event) => {
        const shouldClose = startedOnBackdrop.current && isBackdrop(event);
        startedOnBackdrop.current = false;
        if (shouldClose && !busy) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      {children}
    </dialog>
  );
}
