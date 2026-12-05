import { describe, it, expect } from 'vitest';
import type { PortalUser } from '@domains/access/types.js';
import { updateMail, updateUrl } from '../mail.js';

const user: PortalUser = {
  id: 'u1',
  email: 'mf@x.com',
  name: 'María Fernández',
  grants: [],
  disabled: false,
  sessionVersion: 1,
  createdAt: '',
  createdBy: 'oskr814',
};

describe('updateMail (#462)', () => {
  const url = updateUrl('https://portal.example.com', 'northwind/shoppingcart', 'v1.2.3');

  it('carries the update’s headline and description, the same for everyone, with the link to Novedades', () => {
    expect(url).toBe('https://portal.example.com/novedades/northwind/shoppingcart/v1.2.3');
    const mail = updateMail(
      user,
      { apps: ['Backoffice', 'Shopping Cart'], title: 'Filtrar los pedidos por cliente', description: 'En Pedidos, un filtro <nuevo> por cliente.' },
      url,
      'https://portal.example.com',
    );
    expect(mail).toMatchObject({ to: 'mf@x.com', topic: 'deployed', subject: 'Nueva actualización: Filtrar los pedidos por cliente' });
    expect(mail.text).toBe(
      `Hola María,\n\nYa está en la aplicación una actualización de Backoffice, Shopping Cart:\n\nFiltrar los pedidos por cliente\nEn Pedidos, un filtro <nuevo> por cliente.\n\nLo que trae, en Novedades: ${url}\n\nSi no ves los cambios, recarga la página.`,
    );
    expect(mail.html).toContain('En Pedidos, un filtro &lt;nuevo&gt; por cliente.');
    expect(mail.html).toContain('Ver la actualización');
  });

  it('without the written update, says which requests it carried', () => {
    const mail = updateMail(
      user,
      { apps: ['Backoffice'], title: 'Actualización v1.2.3', requests: ['Abrir la ficha del cliente', 'El total visible'] },
      url,
      'https://portal.example.com',
    );
    expect(mail.subject).toBe('Nueva actualización de Backoffice');
    expect(mail.text).toContain('Actualización v1.2.3\nTrae: "Abrir la ficha del cliente", "El total visible".');
  });
});
