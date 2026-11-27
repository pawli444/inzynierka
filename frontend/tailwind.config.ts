import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: '#a43924',
        'brand-hover': '#822b1c',
        'brand-soft': '#f9ded2',
        'brand-wash': '#fff0e3',
        accent: '#17645d',
        canvas: '#fffbf2',
        ink: '#242824',
        muted: '#535a50',
        'hero-surface': '#ffe08b',
        'hero-text': '#242824',
        'hero-muted': '#443924',
        'hero-accent': '#8b311d',
        'hero-accent-hover': '#6f2918',
        'offer-tomato': '#ffd6c7',
        'offer-sun': '#fff0a8',
        'offer-mint': '#d9f3e7',
        'offer-blue': '#dcebf9',
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
} satisfies Config;
