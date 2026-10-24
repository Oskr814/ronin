// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { leadIcon } from './lead-icon.js';

describe('leadIcon', () => {
  it("turns ronin's leading emoji into an icon, out of the text", () => {
    const lead = leadIcon('🛑 Bajé la preview de este PR.');
    expect(lead.text).toBe('Bajé la preview de este PR.');
    expect(render(<>{lead.icon}</>).container.querySelector('.lead-ic.idle svg')).not.toBeNull();
    expect(leadIcon('⚠️ No activé el auto-merge').text).toBe('No activé el auto-merge');
    expect(render(<>{leadIcon('⚠️ x').icon}</>).container.querySelector('.lead-ic.warn')).not.toBeNull();
  });

  it('leaves alone a text without one, and drops an unknown one without an icon', () => {
    expect(leadIcon('Este PR no tiene una preview levantada.')).toEqual({ icon: null, text: 'Este PR no tiene una preview levantada.' });
    expect(leadIcon('🥷 hola')).toEqual({ icon: null, text: 'hola' });
    expect(leadIcon('Listo 🚀').text).toBe('Listo 🚀');
  });
});
