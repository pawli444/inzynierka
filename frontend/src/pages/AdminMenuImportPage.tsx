import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { importMenuCsv, previewMenuCsv } from '../api/admin-menu';
import { pln } from '../api/meals';
import { apiError } from '../api/http';
import { usePageTitle } from '../hooks/use-page-title';
const maxBytes = 256 * 1024;
export function AdminMenuImportPage() {
  usePageTitle('Import menu');
  const [csv, setCsv] = useState(''),
    [fileError, setFileError] = useState('');
  const client = useQueryClient();
  const preview = useMutation({ mutationFn: previewMenuCsv });
  const upload = useMutation({
    mutationFn: importMenuCsv,
    onSuccess: async () => {
      preview.reset();
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin-menu'] }),
        client.invalidateQueries({ queryKey: ['menu'] }),
        client.invalidateQueries({ queryKey: ['meal'] }),
      ]);
    },
  });
  const busy = preview.isPending || upload.isPending;
  const setContent = (content: string) => {
    preview.reset();
    upload.reset();
    setFileError('');
    if (new TextEncoder().encode(content).length > maxBytes) {
      setFileError('Plik jest za duży. Podziel go na części do 256 KiB i 500 wierszy.');
      setCsv('');
    } else setCsv(content);
  };
  const errors = upload.data?.errors ?? preview.data?.errors;
  return (
    <section className="admin-page">
      <span className="eyebrow">Import katalogu</span>
      <h1>Wczytaj posiłki z CSV</h1>
      <p>
        Najpierw sprawdź podgląd. Import dodaje nowe pozycje; istniejące edytuj w{' '}
        <Link className="text-link" to="/admin/menu">
          katalogu
        </Link>
        . Poprawne wiersze mogą zostać zapisane mimo błędów pozostałych.
      </p>
      <details className="order-panel">
        <summary>Format pliku i przykład</summary>
        <p>
          UTF-8, separator przecinek, nagłówki w pierwszym wierszu. Cena w groszach, gramatury w
          gramach. Składniki muszą istnieć w słowniku. Listy diet i alergenów rozdziel średnikiem,
          składniki pionową kreską.
        </p>
        <pre className="csv-example">
          {
            'slug,name,description,category,pricePln,weightG,calories,proteinG,carbsG,fatG,ingredients,allergens,dietTags\nowsianka,Owsianka,Owsianka na mleku,BREAKFAST,1500,250,200,25,25,0,ingredient-code:250,MILK,VEGETARIAN'
          }
        </pre>
        <p>
          To przykład struktury — kod składnika i wartości odżywcze zastąp zgodnymi z własnym
          słownikiem.
        </p>
      </details>
      <fieldset disabled={busy} className="order-panel">
        <div className="form-field">
          <label htmlFor="menu-file">Plik CSV (do 256 KiB, 500 wierszy)</label>
          <input
            id="menu-file"
            type="file"
            accept=".csv,text/csv"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > maxBytes) {
                setContent('');
                setFileError('Plik jest za duży. Maksymalnie 256 KiB.');
                return;
              }
              try {
                setContent(await file.text());
              } catch {
                setContent('');
                setFileError('Nie udało się odczytać pliku. Wybierz go ponownie.');
              }
            }}
          />
        </div>
        <div className="form-field">
          <label htmlFor="menu-csv">Treść CSV do sprawdzenia</label>
          <textarea
            id="menu-csv"
            rows={8}
            value={csv}
            onChange={(event) => setContent(event.target.value)}
          />
        </div>
        <button
          className="button secondary"
          disabled={!csv.trim()}
          onClick={() => {
            upload.reset();
            preview.mutate(csv);
          }}
        >
          {preview.isPending ? 'Sprawdzam…' : 'Sprawdź podgląd'}
        </button>
      </fieldset>
      {(fileError || preview.isError || upload.isError) && (
        <p className="error-message" role="alert">
          {fileError ||
            apiError(
              preview.error ?? upload.error,
              'Nie udało się odczytać CSV. Sprawdź nagłówki, separatory i liczbę kolumn. Przy błędzie zapisu sprawdź katalog przed ponowieniem importu.',
            )}
        </p>
      )}
      {preview.data && (
        <div className="order-panel">
          <h2>Podgląd bez zapisu</h2>
          <p>
            Wiersze: {preview.data.total}. Poprawne: {preview.data.valid}. Błędne:{' '}
            {preview.data.failed}.
          </p>
          <p>
            Pierwsze 10 poprawnych pozycji. Dostępność i unikalność są ponownie sprawdzane przy
            zapisie.
          </p>
          <ul>
            {preview.data.items.map((item) => (
              <li key={item.row}>
                {item.row}. {item.name} · {item.calories} kcal · {pln(item.pricePln)}
              </li>
            ))}
          </ul>
          <button
            className="button primary"
            disabled={busy || !preview.data.valid}
            onClick={() => upload.mutate(csv)}
          >
            {upload.isPending ? 'Importuję…' : `Importuj poprawne wiersze (${preview.data.valid})`}
          </button>
        </div>
      )}
      {upload.data && (
        <p role="status" className="success-message">
          Import zakończony. Zapisano: {upload.data.imported}. Błędne: {upload.data.failed}. Nie
          ponawiaj całego pliku; popraw i wyślij wyłącznie niezapisane wiersze.
        </p>
      )}
      {!!errors?.length && (
        <div className="order-panel" role="region" aria-label="Błędy wierszy CSV">
          <h2>Wiersze wymagające poprawy</h2>
          <ul>
            {errors.map((error) => (
              <li key={error.row}>
                Wiersz {error.row}
                {error.slug ? ` (${error.slug})` : ''}: {error.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
