import { useState } from 'react';
import { ALLERGENS, DIET_TYPES, orderMealSlots } from '@nutriplan/contracts';
import {
  ingredientTotals,
  mealInputSchema,
  type AdminMeal,
  type MealInput,
  type Ingredient,
} from '../api/admin-menu';
import { categoryLabels, dietLabels } from '../api/meals';
export function AdminMealForm({
  meal,
  ingredients,
  allergens,
  busy,
  save,
  cancel,
}: {
  meal?: AdminMeal;
  ingredients: Ingredient[];
  allergens: { code: (typeof ALLERGENS)[number]; name: string }[];
  busy: boolean;
  save: (meal: MealInput) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState(meal?.name ?? ''),
    [slug, setSlug] = useState(meal?.slug ?? ''),
    [description, setDescription] = useState(meal?.description ?? '');
  const [category, setCategory] = useState(meal?.category ?? 'LUNCH');
  const [price, setPrice] = useState(meal ? String(meal.pricePln / 100) : '');
  const [items, setItems] = useState(
    meal?.ingredients.map(({ code, amountG }) => ({ code, amountG })) ?? [
      { code: '', amountG: 100 },
    ],
  );
  const [codes, setCodes] = useState(meal?.allergens.map((a) => a.code) ?? []),
    [diets, setDiets] = useState(meal?.dietTags ?? []);
  const [available, setAvailable] = useState(meal?.isAvailable ?? true);
  const [imageUrl, setImageUrl] = useState(meal?.imageUrl ?? ''),
    [source, setSource] = useState(meal?.source ?? ''),
    [sourceUrl, setSourceUrl] = useState(meal?.sourceUrl ?? ''),
    [prepTime, setPrepTime] = useState(meal?.prepTimeMin ? String(meal.prepTimeMin) : '');
  const [errors, setErrors] = useState<string[]>([]);
  const totals = ingredientTotals(items, ingredients);
  return (
    <form
      className="order-panel admin-meal-form"
      onSubmit={(event) => {
        event.preventDefault();
        const result = mealInputSchema.safeParse({
          name,
          slug,
          description,
          category,
          pricePln: Math.round(Number(price) * 100),
          ...totals,
          ingredients: items,
          allergenCodes: codes,
          dietTags: diets,
          imageUrl: imageUrl.trim() || null,
          source: source.trim() || null,
          sourceUrl: sourceUrl.trim() || null,
          prepTimeMin: prepTime ? Number(prepTime) : null,
          isAvailable: available,
        });
        if (!result.success) {
          setErrors(
            result.error.issues.map(
              (issue) =>
                `${({ slug: 'Slug: użyj małych liter, cyfr i myślników', name: 'Nazwa: 2–160 znaków', description: 'Opis: 10–2000 znaków', pricePln: 'Cena: 0,01–10 000 zł', calories: 'Skład musi dawać 50–1500 kcal i spójne makro (tolerancja 10%)', ingredients: 'Wybierz 1–100 różnych składników i dodatnią gramaturę', weightG: 'Masa posiłku: 1–10 000 g', imageUrl: 'Podaj poprawny adres zdjęcia', sourceUrl: 'Podaj poprawny link źródłowy' } as Record<string, string>)[String(issue.path[0])] ?? 'Sprawdź wartości odżywcze i pozostałe pola formularza'}.`,
            ),
          );
          return;
        }
        if (
          items.some((item) => !ingredients.some((ingredient) => ingredient.code === item.code))
        ) {
          setErrors(['Wybierz istniejące składniki.']);
          return;
        }
        setErrors([]);
        save(result.data);
      }}
    >
      <h2>{meal ? 'Edytuj posiłek' : 'Nowy posiłek'}</h2>
      <fieldset disabled={busy}>
        <div className="form-field">
          <label htmlFor="meal-name">Nazwa</label>
          <input
            id="meal-name"
            required
            minLength={2}
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-slug">Slug (unikalny adres)</label>
          <input
            id="meal-slug"
            required
            minLength={2}
            maxLength={120}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            placeholder="owsianka-z-owocami"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-description">Opis</label>
          <textarea
            id="meal-description"
            required
            minLength={10}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="form-row">
          <div className="form-field">
            <label htmlFor="meal-category">Kategoria</label>
            <select
              id="meal-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as typeof category)}
            >
              {orderMealSlots.map((value) => (
                <option key={value} value={value}>
                  {categoryLabels[value]}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="meal-price">Cena (zł)</label>
            <input
              id="meal-price"
              type="number"
              required
              min="0.01"
              max="10000"
              step="0.01"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
        </div>
        <fieldset>
          <legend>Składniki i gramatura</legend>
          {items.map((item, index) => (
            <div className="ingredient-row" key={index}>
              <div className="form-field">
                <label htmlFor={`ingredient-${index}`}>Składnik {index + 1}</label>
                <select
                  id={`ingredient-${index}`}
                  required
                  value={item.code}
                  onChange={(e) =>
                    setItems(
                      items.map((value, i) =>
                        i === index ? { ...value, code: e.target.value } : value,
                      ),
                    )
                  }
                >
                  <option value="">Wybierz składnik</option>
                  {ingredients.map((ingredient) => (
                    <option key={ingredient.code} value={ingredient.code}>
                      {ingredient.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor={`amount-${index}`}>Gramatura {index + 1} (g)</label>
                <input
                  id={`amount-${index}`}
                  type="number"
                  required
                  min="0.01"
                  max="10000"
                  step="0.01"
                  value={item.amountG || ''}
                  onChange={(e) =>
                    setItems(
                      items.map((value, i) =>
                        i === index ? { ...value, amountG: Number(e.target.value) } : value,
                      ),
                    )
                  }
                />
              </div>
              <button
                type="button"
                className="text-link"
                disabled={items.length === 1}
                onClick={() => setItems(items.filter((_, i) => i !== index))}
              >
                Usuń składnik {index + 1}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="button secondary"
            disabled={items.length >= 100}
            onClick={() => setItems([...items, { code: '', amountG: 100 }])}
          >
            Dodaj składnik
          </button>
        </fieldset>
        <output className="nutrition-preview">
          Z gramatury: {totals.weightG} g · {totals.calories} kcal · białko {totals.proteinG} g ·
          węglowodany {totals.carbsG} g · tłuszcz {totals.fatG} g
        </output>
        <p className="input-hint">
          Kalorie, makro i masa wynikają ze składników. Zapis przelicza je również w bazie. Alergeny
          i diety oznacz zgodnie ze składem.
        </p>
        <fieldset>
          <legend>Alergeny</legend>
          <div className="checkbox-grid">
            {allergens.map((allergen) => (
              <label key={allergen.code}>
                <input
                  type="checkbox"
                  checked={codes.includes(allergen.code)}
                  onChange={(e) =>
                    setCodes(
                      e.target.checked
                        ? [...codes, allergen.code]
                        : codes.filter((code) => code !== allergen.code),
                    )
                  }
                />
                {allergen.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Diety</legend>
          <div className="checkbox-grid">
            {DIET_TYPES.map((diet) => (
              <label key={diet}>
                <input
                  type="checkbox"
                  checked={diets.includes(diet)}
                  onChange={(e) =>
                    setDiets(
                      e.target.checked ? [...diets, diet] : diets.filter((value) => value !== diet),
                    )
                  }
                />
                {dietLabels[diet]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="form-field">
          <label htmlFor="meal-image">Adres zdjęcia (opcjonalny)</label>
          <input
            id="meal-image"
            type="url"
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-source">Źródło danych (opcjonalne)</label>
          <input
            id="meal-source"
            maxLength={200}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-source-url">Link do źródła (opcjonalny)</label>
          <input
            id="meal-source-url"
            type="url"
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label htmlFor="meal-prep">Przygotowanie w minutach (opcjonalne)</label>
          <input
            id="meal-prep"
            type="number"
            min="1"
            max="1440"
            step="1"
            value={prepTime}
            onChange={(e) => setPrepTime(e.target.value)}
          />
        </div>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={available}
            onChange={(e) => setAvailable(e.target.checked)}
          />
          Dostępny w menu klienta
        </label>
        <div className="form-actions">
          <button type="submit" className="button primary">
            {busy ? 'Zapisuję…' : 'Zapisz posiłek'}
          </button>
          <button type="button" className="button secondary" onClick={cancel}>
            Zamknij formularz
          </button>
        </div>
      </fieldset>
      {errors.length > 0 && (
        <div role="alert" className="error-message">
          <p>Popraw dane formularza:</p>
          <ul>
            {errors.map((error, i) => (
              <li key={i}>{error}</li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}
