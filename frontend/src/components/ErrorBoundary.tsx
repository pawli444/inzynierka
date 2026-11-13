import { Component, type ReactNode } from 'react';
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <main className="reading-page" role="alert">
          <span className="eyebrow">Przerwa w działaniu widoku</span>
          <h1>Nie udało się wyświetlić strony</h1>
          <p>
            Odśwież stronę lub wróć na początek. Jeśli błąd się powtarza, spróbuj ponownie później.
          </p>
          <div className="form-actions">
            <button className="button primary" onClick={() => window.location.reload()}>
              Odśwież stronę
            </button>
            <a className="button secondary" href="/">
              Wróć na początek
            </a>
          </div>
        </main>
      );
    return this.props.children;
  }
}
