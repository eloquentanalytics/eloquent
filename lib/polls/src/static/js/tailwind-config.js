/**
 * Shared Tailwind CSS config for all Eloquent Poll pages.
 * Single source of truth: Bright Clover color scheme.
 * Include after cdn.tailwindcss.com, before any page markup.
 */
tailwind.config = {
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: '#0E8E55',
        'primary-hover': '#14A464',
        'primary-active': '#0A7846',
        accent: '#E09040',
        'surface-section': '#D0F0DC',
        'surface-subtle': '#E2F6EA',
        'surface-warm': '#FFF6E6',
        'surface-inverse': '#063820',
        slate: {
          50:  '#FAF6EC',
          100: '#F0EDE3',
          200: '#DCD2BC',
          300: '#C8CABC',
          400: '#8A9A8E',
          500: '#6B7B70',
          600: '#406050',
          700: '#2C4038',
          800: '#1A2E22',
          900: '#141C16',
          950: '#0A0F0C'
        }
      },
      fontFamily: {
        sans: ['"Inter"', 'sans-serif'],
        serif: ['"DM Serif Display"', 'serif'],
        mono: ['"SF Mono"', '"Menlo"', 'monospace']
      },
      animation: {
        'fade-in': 'fadeIn 0.4s ease-out forwards',
      },
      keyframes: {
        fadeIn: {
          '0%':   { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        }
      }
    }
  }
};
