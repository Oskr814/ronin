// ESLint (#478): reglas que usan los tipos, sobre el código de src/ y test/.
// `pnpm lint` corre esto; el CI lo corre entre typecheck y test.
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const uiFiles = ['src/apps/dashboard/**/*.{ts,tsx}', 'src/apps/portal/**/*.{ts,tsx}', 'src/ui/**/*.{ts,tsx}'];

export default tseslint.config(
  {
    // `pnpm lint` revisa src/ y test/, que son lo que cubren los tsconfig.
    // Los .js de ahí son copias de terceros (vendor/) o se sirven tal cual
    // (public/).
    ignores: ['**/*.{js,mjs,cjs}'],
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // Los tsconfig de cada parte, en vez del más cercano a cada archivo:
        // src/ui/ no tiene uno propio, y lo cubren los del tablero y el portal.
        project: ['./tsconfig.test.json', './src/apps/dashboard/tsconfig.json', './src/apps/portal/tsconfig.json', './src/apps/live/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      // Lo que se lanza a propósito sin esperar lleva `void`.
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          args: 'after-used',
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
          // `catch (e)` sin usar `e` no es un error: el bloque decide qué
          // hacer cuando falla, y nombrarlo ayuda a leer.
          caughtErrors: 'none',
        },
      ],
      // `import('…').Tipo` en una anotación queda permitido: el código lo usa
      // para no cargar un módulo solo por un tipo, y no cambia lo que se emite.
      '@typescript-eslint/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
    },
  },
  {
    // Los hooks, solo en la UI: en el servidor y los tests hay funciones que
    // empiezan con `use` (`useTestDb`, `use`) y no son hooks de React.
    files: uiFiles,
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // Un efecto que se salta una dependencia a propósito lo dice con un
      // eslint-disable-next-line y el motivo en la línea de antes (#478).
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
