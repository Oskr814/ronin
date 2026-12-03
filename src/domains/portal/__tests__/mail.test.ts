import { describe, it, expect } from 'vitest';
import {
  bigRequestMail,
  closedMail,
  doneMail,
  interviewMail,
  linkMail,
  understoodMail,
  prototypeMail,
  replyMail,
  teamPrMail,
  teamRequestMail,
  updateMail,
  updateUrl,
} from '../mail.js';
import type { PortalUser } from '@domains/access/types.js';
import type { PortalRequest } from '../requests.js';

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
const request = (over: Partial<PortalRequest> = {}): PortalRequest => ({
  number: 31,
  userId: 'u1',
  repo: 'northwind/shoppingcart',
  app: 'backoffice',
  title: 'Abrir la ficha del cliente',
  status: 'asking',
  questions: 1,
  messages: [
    { id: 1, from: 'person', text: 'Quiero <b>abrir</b> la ficha', images: ['1-1.png'], at: '2026-10-17T10:00:00Z' },
    { id: 2, from: 'ronin', text: '¿En las tres pantallas?', images: [], at: '2026-10-17T10:02:00Z' },
  ],
  createdAt: '',
  updatedAt: '',
  ...over,
});
const URL = 'https://ronin-agent.example.com';

describe('portal mails', () => {
  it("a question carries ronin's reply and the link to answer it", () => {
    const mail = replyMail(request(), user, URL);
    expect(mail).toMatchObject({ to: 'mf@x.com', subject: 'ronin te hizo una pregunta: Abrir la ficha del cliente' });
    expect(mail.text).toContain('¿En las tres pantallas?');
    expect(mail.text).toContain(`${URL}/p/31`);
    expect(replyMail(request({ status: 'minor' }), user, URL).subject).toMatch(/^ronin te respondió/);
  });

  it('an interview says how many questions ronin left and links to the form (#225)', () => {
    const asked = request({
      status: 'interviewing',
      messages: [
        { id: 1, from: 'person', text: 'Precios para mayoristas', images: [], at: '' },
        {
          id: 2,
          from: 'ronin',
          text: 'Es más que un ajuste.',
          images: [],
          questions: [
            { id: 'a', kind: 'text', text: '¿Quién?' },
            { id: 'b', kind: 'text', text: '¿Cuándo?' },
          ],
          at: '',
        },
      ],
    });
    const mail = interviewMail(asked, user, URL);
    expect(mail.subject).toBe('ronin te dejó unas preguntas: Abrir la ficha del cliente');
    expect(mail.text).toContain('ronin te dejó 2 preguntas sobre tu pedido P-31');
    expect(mail.text).toContain('Es más que un ajuste.');
    expect(mail.text).toContain(`${URL}/p/31`);
    expect(mail.html).toContain('Responder las preguntas');
  });

  it('the summary after the interview lists the decisions and links to confirm them (#225)', () => {
    const shown = request({
      status: 'confirming',
      messages: [
        { id: 1, from: 'person', text: 'Precios para mayoristas', images: [], at: '' },
        {
          id: 2,
          from: 'ronin',
          text: 'Así lo entendí.',
          images: [],
          understood: { decisions: [{ topic: 'Quién decide', decision: 'Ventas' }], out: [], team: [] },
          at: '',
        },
      ],
    });
    const mail = understoodMail(shown, user, URL);
    expect(mail.subject).toBe('Revisa lo que entendí: Abrir la ficha del cliente');
    expect(mail.text).toContain('- Quién decide: Ventas');
    expect(mail.html).toContain('Revisar el resumen');
  });

  it('a big one tells the person the team has it', () => {
    const mail = bigRequestMail(request({ status: 'big' }), user, URL);
    expect(mail.subject).toBe('Recibimos tu pedido: Abrir la ficha del cliente');
    expect(mail.text).toMatch(/equipo de desarrollo/);
  });

  it("the team's mail has the verdict, the conversation and where the images are", () => {
    const mail = teamRequestMail(
      request({ status: 'minor', verdict: { kind: 'minor', proposal: 'Un enlace', instruction: 'x', summary: 'ClientInfoPanel.tsx', at: '' } }),
      user,
      'team@x.com',
      '/data/requests/31/img',
    );
    expect(mail).toMatchObject({ to: 'team@x.com', subject: '[ronin] Pedido P-31 del portal (ajuste chico): Abrir la ficha del cliente' });
    for (const part of ['María Fernández <mf@x.com>', 'Propuesta: Un enlace', 'ClientInfoPanel.tsx', '¿En las tres pantallas?', '/data/requests/31/img'])
      expect(mail.text).toContain(part);
  });

  it("the team's mail has what the person decided in the interview (#225)", () => {
    const r = request({
      status: 'big',
      interview: { rounds: 1, corrections: 0, confirmed: true },
      verdict: { kind: 'big', reason: 'Regla nueva', summary: 'PriceList', at: '' },
      messages: [
        { id: 1, from: 'person', text: 'Precios', images: [], at: '2026-10-17T10:00:00Z' },
        { id: 2, from: 'person', text: '', images: [], answers: [{ id: 'q', question: '¿Quién?', answer: 'Gerencia' }], at: '2026-10-17T10:05:00Z' },
        {
          id: 3,
          from: 'ronin',
          text: 'Así lo entendí',
          images: [],
          understood: { decisions: [{ topic: 'Quién decide', decision: 'Gerencia' }], out: [], team: ['Los avisos'] },
          at: '2026-10-17T10:06:00Z',
        },
      ],
    });
    const mail = teamRequestMail(r, user, 'team@x.com', '/data');
    expect(mail.text).toContain('Lo que definió la persona (lo confirmó):\n- Quién decide: Gerencia\nPara decidir el equipo: Los avisos');
    expect(teamRequestMail(request(), user, 'team@x.com', '/data').text).not.toContain('Lo que definió');
  });

  it('the prototype mail sends the person to the portal, where the images are', () => {
    const mail = prototypeMail(request({ status: 'proposed' }), user, URL);
    expect(mail.subject).toBe('Tu prototipo está listo: Abrir la ficha del cliente');
    expect(mail.text).toContain(`${URL}/p/31`);
    expect(mail.html).not.toContain('<img');
  });

  it('an approved or turned-down prototype tells the team, with the last prototype and its diff', () => {
    const prototypes = [{ round: 1, summary: 'Hace un Link', patch: '1.diff', messageId: 3, at: '' }];
    const verdict = { kind: 'minor' as const, proposal: 'Un enlace', instruction: 'x', summary: 'ClientInfoPanel.tsx', at: '' };
    const approved = teamRequestMail(
      request({ status: 'approved', verdict, prototypes, decision: { kind: 'approved', at: '' } }),
      user,
      'team@x.com',
      '/data/requests/31',
      '+<Link>',
    );
    expect(approved.subject).toBe('[ronin] Pedido P-31 del portal (prototipo aprobado): Abrir la ficha del cliente');
    for (const part of [
      'La persona vio el prototipo: prototipo aprobado.',
      'El prototipo 1:\nHace un Link',
      'Diff del prototipo 1:',
      '+<Link>',
      'los diffs de los prototipos',
    ])
      expect(approved.text).toContain(part);
    const rejected = teamRequestMail(
      request({
        status: 'big',
        verdict: { ...verdict, kind: 'big', reason: 'La persona no aprobó el prototipo.' },
        prototypes,
        decision: { kind: 'rejected', at: '' },
      }),
      user,
      'team@x.com',
      '/data/requests/31',
    );
    expect(rejected.subject).toContain('(prototipo no aprobado)');
    expect(bigRequestMail(request({ status: 'big', decision: { kind: 'rejected', at: '' } }), user, URL).text).toContain(
      'lo que conversamos sobre el prototipo',
    );
  });

  it('tells the person when it merged, and the team when its PR waits for them', () => {
    expect(doneMail(request({ status: 'done' }), user, URL)).toMatchObject({
      to: 'mf@x.com',
      subject: 'Listo, sale en la próxima actualización: Abrir la ficha del cliente',
    });
    const team = teamPrMail(
      request({ status: 'approved', issue: { number: 9, url: 'https://github.com/x/y/issues/9' } }),
      user,
      'team@x.com',
      'https://github.com/x/y/pull/10',
    );
    expect(team.subject).toBe('[ronin] Pull request para aprobar: pedido P-31 del portal (Abrir la ficha del cliente)');
    for (const part of ['https://github.com/x/y/pull/10', 'ronin:auto-merge', 'https://github.com/x/y/issues/9']) expect(team.text).toContain(part);
  });

  it('tells the person when the team closed its issue, solved or not for now', () => {
    expect(closedMail(request({ status: 'resolved' }), user, URL)).toMatchObject({
      subject: 'Resuelto: Abrir la ficha del cliente',
      text: expect.stringContaining('resolvió tu pedido P-31'),
    });
    expect(closedMail(request({ status: 'declined' }), user, URL)).toMatchObject({
      subject: 'Revisamos tu pedido: Abrir la ficha del cliente',
      text: expect.stringContaining('decidió no hacerlo por ahora'),
    });
  });

  it('escapes what people wrote in the HTML', () => {
    expect(linkMail({ ...user, name: '<script>x</script>' }, 'invite', `${URL}/contrasena#t=abc`, URL, []).html).not.toContain('<script>');
    expect(
      replyMail(request({ messages: [{ id: 2, from: 'ronin', text: '<img src=x onerror=alert(1)>', images: [], at: '' }] }), user, URL).html,
    ).not.toContain('<img');
  });
});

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
