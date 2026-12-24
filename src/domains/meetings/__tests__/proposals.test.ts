import { describe, it, expect } from 'vitest';
import { parseProposals, proposalCount, type ProposalContext } from '../proposals.js';

const CTX: ProposalContext = {
  lines: 12,
  openIssues: new Map([
    [915, "Buscar 'pena' sin tilde no encuentra clientes"],
    [923, 'Caché de imágenes del catálogo'],
  ]),
  linear: { projects: ['Avisos de stock para clientes', 'Mejoras del checkout'], people: ['Ana Pérez', 'Luis Gómez'] },
};

const issue = (titulo: string, extra: Record<string, unknown> = {}) => ({
  titulo,
  descripcion: `## Qué\n${titulo}`,
  por_que: 'No hay issue parecido.',
  citas: [2],
  ...extra,
});
const parse = (r: unknown, ctx = CTX) => parseProposals(JSON.stringify(r), ctx);

describe('parseProposals', () => {
  it('takes what holds against the notes, the issues and Linear', () => {
    const out = parse({
      resumen: 'Se habló de devoluciones y de un reporte para bodega.',
      proyectos: [
        {
          nombre: 'Devoluciones de pedidos mayoristas',
          descripcion: 'Registrar devoluciones.',
          por_que: 'Ningún proyecto lo cubre.',
          citas: [3, 1, 3, 99],
          lider: 'ana pérez',
          issues: [issue('Modelo de devolución', { citas: [3] }), issue('Pantalla de devolución', { citas: [3], ciclo: 'próximo' })],
        },
      ],
      issues: [issue('Exportar pedidos a Excel', { proyecto: 'mejoras DEL checkout', ciclo: 'actual' })],
      comentarios: [{ issue: 915, comentario: 'Se acordó darle prioridad.', por_que: 'Ya existe.', citas: [4], ciclo: 'proximo' }],
      descartado: [{ tema: 'Caché de imágenes', motivo: 'Ya está en curso: #923.', citas: [6] }],
    });
    expect(out).toEqual({
      summary: 'Se habló de devoluciones y de un reporte para bodega.',
      reply: '',
      projects: [
        {
          id: 'p1',
          name: 'Devoluciones de pedidos mayoristas',
          description: 'Registrar devoluciones.',
          why: 'Ningún proyecto lo cubre.',
          cites: [1, 3],
          lead: 'Ana Pérez',
          issues: [
            { id: 'p1-1', title: 'Modelo de devolución', body: '## Qué\nModelo de devolución', why: 'No hay issue parecido.', cites: [3] },
            { id: 'p1-2', title: 'Pantalla de devolución', body: '## Qué\nPantalla de devolución', why: 'No hay issue parecido.', cites: [3], cycle: 'next' },
          ],
        },
      ],
      issues: [
        {
          id: 'i1',
          title: 'Exportar pedidos a Excel',
          body: '## Qué\nExportar pedidos a Excel',
          why: 'No hay issue parecido.',
          cites: [2],
          project: 'Mejoras del checkout',
          cycle: 'current',
        },
      ],
      comments: [
        {
          id: 'c1',
          issue: 915,
          issueTitle: "Buscar 'pena' sin tilde no encuentra clientes",
          body: 'Se acordó darle prioridad.',
          why: 'Ya existe.',
          cites: [4],
          cycle: 'next',
        },
      ],
      discarded: [{ topic: 'Caché de imágenes', why: 'Ya está en curso: #923.', cites: [6] }],
      dropped: [],
    });
    expect(proposalCount(out)).toBe(3);
  });

  it('drops what can not stand, and says why', () => {
    const out = parse({
      proyectos: [
        { nombre: 'Mejoras del checkout', citas: [1], issues: [issue('a')] },
        { nombre: 'Sin citas', citas: [], issues: [issue('b')] },
        { nombre: 'Sin issues', citas: [1], issues: [] },
      ],
      issues: [issue('Inventado', { citas: [40] }), issue('', {}), issue('Con proyecto que no existe', { proyecto: 'Otro' })],
      comentarios: [
        { issue: 1, comentario: 'x', citas: [1] },
        { issue: 923, comentario: '', citas: [1] },
      ],
      lider: 'nadie',
    });
    expect(out.projects).toEqual([]);
    expect(out.issues.map((i) => [i.title, i.project])).toEqual([['Con proyecto que no existe', undefined]]);
    expect(out.comments).toEqual([]);
    expect(out.dropped).toEqual([
      'proyecto "Mejoras del checkout": ya existe en Linear',
      'proyecto "Sin citas": sin citas de las notas',
      'proyecto "Sin issues": sin issues',
      'issue "Inventado": sin citas de las notas',
      'issue "(sin título)": sin título o sin descripción',
      'proyecto "Otro" del issue "Con proyecto que no existe": no existe en Linear',
      'comentario en #1: no es un issue abierto del repositorio',
      'comentario en #923: vacío',
    ]);
  });

  it("assigns an issue to someone of the team the notes name, and to nobody when they aren't there (#1146)", () => {
    // Arrange
    const issues = [issue('Exportar', { asignado: 'luis gomez' }), issue('Imprimir', { asignado: 'Marta' })];

    // Act
    const out = parse({ issues });
    const github = parse({ issues }, { ...CTX, linear: null });

    // Assert
    expect(out.issues.map((i) => i.assignee)).toEqual(['Luis Gómez', undefined]);
    expect(out.dropped).toEqual([expect.stringContaining('asignado "Marta"')]);
    expect(github.issues.map((i) => i.assignee)).toEqual([undefined, undefined]);
    expect(github.dropped).toEqual([]);
  });

  it('without Linear, has no projects: their issues stand alone, with no project, cycle nor lead', () => {
    const out = parse(
      {
        proyectos: [{ nombre: 'Devoluciones', citas: [1], lider: 'Ana Pérez', issues: [issue('Modelo de devolución', { ciclo: 'actual' })] }],
        issues: [issue('Exportar', { proyecto: 'Mejoras del checkout' })],
      },
      { ...CTX, linear: null },
    );
    expect(out.projects).toEqual([]);
    expect(out.issues.map((i) => ({ id: i.id, title: i.title, project: i.project, cycle: i.cycle }))).toEqual([
      { id: 'p1-1', title: 'Modelo de devolución', project: undefined, cycle: undefined },
      { id: 'i1', title: 'Exportar', project: undefined, cycle: undefined },
    ]);
  });

  it('an empty answer is a valid one, and anything but an object is not', () => {
    expect(proposalCount(parse({ resumen: 'Nada nuevo.', proyectos: [], issues: [], comentarios: [], descartado: [] }))).toBe(0);
    expect(() => parseProposals('[]', CTX)).toThrow('no es un objeto JSON');
    expect(() => parseProposals('no', CTX)).toThrow();
  });

  it('with the issues in another tracker, a comment goes on an open issue by its key (#501, B7f)', () => {
    const ctx: ProposalContext = { ...CTX, openIssues: new Map<number | string, string>([['ENG-12', 'Buscar sin tilde']]) };

    const out = parse(
      {
        resumen: '',
        comentarios: [
          { issue: 'ENG-12', comentario: 'Prioridad acordada.', citas: [4] },
          { issue: 'ENG-99', comentario: 'No existe.', citas: [4] },
          { issue: 12, comentario: 'Un número no es su clave.', citas: [4] },
        ],
      },
      ctx,
    );

    expect(out.comments).toEqual([{ id: 'c1', issue: 'ENG-12', issueTitle: 'Buscar sin tilde', body: 'Prioridad acordada.', why: '', cites: [4] }]);
    expect(out.dropped).toEqual(['comentario en ENG-99: no es un issue abierto del repositorio', 'comentario en #12: no es un issue abierto del repositorio']);
  });
});
