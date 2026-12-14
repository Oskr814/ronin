// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EffortSelect, ModelSelect, staleModels } from './ModelSelect.js';

// The selectors of a model and its effort (#1019), with an account's list
// (names made up) and without one.

const LIST = [
  { value: 'opus', name: 'Opus 9', default: true, efforts: ['low', 'medium', 'high', 'max'] },
  { value: 'haiku', name: 'Haiku 9', efforts: [] },
  { value: 'claude-opus-8', name: 'Opus 8', older: true, efforts: ['low', 'high'] },
];

const options = (select: HTMLElement) => [...select.querySelectorAll('option')].map((o) => o.textContent);

afterEach(cleanup);

describe('ModelSelect', () => {
  it("offers the aliases with today's name, and the older ones apart", () => {
    render(<ModelSelect models={LIST} value="" empty="Por defecto" label="Modelo" onChange={() => {}} />);

    const select = screen.getByLabelText('Modelo');

    expect(options(select)).toEqual(['Por defecto', 'opus · Opus 9', 'haiku · Haiku 9', 'Opus 8']);
    expect(select.querySelector('optgroup')!.getAttribute('label')).toBe('Modelos anteriores');
    expect(select.querySelector('optgroup')!.textContent).toBe('Opus 8');
  });

  it("without a list, offers ronin's names", () => {
    render(<ModelSelect models={null} value="sonnet" empty="Por defecto" label="Modelo" onChange={() => {}} />);

    const select = screen.getByLabelText('Modelo') as HTMLSelectElement;

    expect(options(select)).toEqual(['Por defecto', 'opus', 'sonnet', 'haiku']);
    expect(select.value).toBe('sonnet');
  });

  it('keeps a value saved that the list no longer has, and says so', () => {
    render(<ModelSelect models={LIST} value="claude-sonnet-7" empty="Por defecto" label="Modelo" onChange={() => {}} />);

    const select = screen.getByLabelText('Modelo') as HTMLSelectElement;

    expect(select.value).toBe('claude-sonnet-7');
    expect(options(select).at(-1)).toBe('claude-sonnet-7 (ya no está en la cuenta)');
    expect(staleModels(LIST, ['opus', 'claude-sonnet-7', ''])).toEqual(['claude-sonnet-7']);
  });

  it('says the empty option as null', () => {
    const onChange = vi.fn();
    render(<ModelSelect models={LIST} value="opus" empty="Por defecto" label="Modelo" onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('Modelo'), { target: { value: '' } });

    expect(onChange).toHaveBeenCalledWith(null);
  });
});

describe('EffortSelect', () => {
  it('offers only the efforts of the model chosen', () => {
    render(<EffortSelect models={LIST} model="claude-opus-8" value="" empty="Por defecto" label="Esfuerzo" onChange={() => {}} />);

    const select = screen.getByLabelText('Esfuerzo');

    expect(options(select)).toEqual(['Por defecto', 'low', 'high']);
  });

  it('is off for a model that takes none', () => {
    render(<EffortSelect models={LIST} model="haiku" value="" empty="Por defecto" label="Esfuerzo" onChange={() => {}} />);

    const select = screen.getByLabelText('Esfuerzo') as HTMLSelectElement;

    expect(select.disabled).toBe(true);
    expect(options(select)).toEqual(['Sin esfuerzo']);
  });

  it("keeps an effort saved that the model doesn't take, and says so", () => {
    render(<EffortSelect models={LIST} model="claude-opus-8" value="max" empty="Por defecto" label="Esfuerzo" onChange={() => {}} />);

    const select = screen.getByLabelText('Esfuerzo') as HTMLSelectElement;

    expect(select.value).toBe('max');
    expect(options(select).at(-1)).toBe('max (el modelo no lo acepta)');
  });
});
