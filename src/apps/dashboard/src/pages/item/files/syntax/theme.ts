import type { ThemeRegistration } from 'shiki/core';

// The colors of the code, by TextMate scope, as GitHub's theme gives them:
// each one is a `--syn-*` of app.css, so the dark theme and the light one
// are the same theme. A token's color names its class (`tk-<name>`), and
// what has none goes as the rest of the code.
const color = (name: string) => `var(--syn-${name})`;

const RULES: Array<[string, string[]]> = [
  ['comment', ['comment', 'punctuation.definition.comment', 'string.comment', 'markup.quote']],
  [
    'keyword',
    ['keyword', 'storage', 'storage.type', 'storage.modifier', 'keyword.operator.new', 'keyword.operator.expression', 'markup.deleted', 'markup.changed'],
  ],
  // Signs aren't keywords: `=`, `+`, `=>`, `&&` go as the rest of the code.
  [
    'ink',
    [
      'keyword.operator',
      'keyword.operator.assignment',
      'keyword.operator.arithmetic',
      'keyword.operator.logical',
      'keyword.operator.relational',
      'keyword.operator.comparison',
      'keyword.operator.ternary',
      'keyword.operator.optional',
      'keyword.operator.type.annotation',
      'storage.type.function.arrow',
    ],
  ],
  ['string', ['string', 'string.regexp', 'string.quoted', 'string.template', 'markup.inline.raw', 'constant.other.symbol']],
  [
    'number',
    [
      'constant',
      'constant.numeric',
      'constant.language',
      'constant.character',
      'entity.name.constant',
      'variable.other.constant',
      'variable.other.enummember',
      'variable.language',
      'support',
      'support.constant',
      'support.variable',
      'meta.property-name',
      'support.type.property-name',
      'meta.object-literal.key',
      'entity.other.attribute-name',
      'markup.heading',
      'markup.list',
      'punctuation.definition.list',
    ],
  ],
  [
    'title',
    [
      'entity.name.function',
      'support.function',
      'meta.function-call entity.name.function',
      'entity.name.section',
      'entity.other.attribute-name.class.css',
      'entity.other.attribute-name.id.css',
    ],
  ],
  [
    'type',
    [
      'entity.name',
      'entity.name.type',
      'entity.name.class',
      'entity.name.namespace',
      'entity.other.inherited-class',
      'support.type',
      'support.class',
      'keyword.type',
      'storage.type.primitive',
      'meta.preprocessor',
      'keyword.control.directive',
      'keyword.other.preprocessor',
      'entity.name.function.preprocessor',
      'meta.decorator',
      'punctuation.decorator',
      'entity.name.function.decorator',
    ],
  ],
  ['tag', ['entity.name.tag', 'support.class.component', 'markup.inserted', 'constant.character.escape']],
  // Inside `${…}`, a JSX `{…}` or a tag's attributes, the code is code again.
  [
    'ink',
    [
      'punctuation.definition.tag',
      'meta.template.expression',
      'meta.embedded',
      'meta.embedded.expression',
      'meta.jsx.children',
      'punctuation.section.embedded',
      'variable.parameter',
      'variable.other.readwrite',
      'entity.name.variable',
    ],
  ],
];

export const THEME: ThemeRegistration = {
  name: 'ronin',
  type: 'dark',
  fg: color('ink'),
  bg: 'transparent',
  settings: [
    ...RULES.map(([name, scope]) => ({ scope, settings: { foreground: color(name) } })),
    { scope: ['markup.italic', 'markup.quote'], settings: { fontStyle: 'italic' } },
    { scope: ['markup.bold', 'markup.heading'], settings: { fontStyle: 'bold' } },
  ],
};

// The class of a token's color: `tk-keyword` for `var(--syn-keyword)`;
// none for the rest of the code.
export function colorClass(color: string | undefined): string | null {
  const name = color && /--syn-([\w-]+)/.exec(color)?.[1];

  return name && name !== 'ink' ? `tk-${name}` : null;
}
