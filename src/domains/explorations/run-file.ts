import { issueRef, type Inventory } from './memory.js';
import type { ExploreFocus } from './plan.js';
import type { RunSummary } from './run.js';

// The run file: what a run planned, tried, proposed and discarded, written
// into the memory directory next to the findings.

function renderFocusLine(focus: ExploreFocus, name: (id: string) => string): string {
  const where = focus.issue ? `el pedido de ${issueRef(focus.issue)}` : focus.text?.trim() ? 'un pedido del tablero' : 'las funciones que eligió una persona';
  const chosen = !focus.text?.trim() && focus.functions?.length ? `: ${focus.functions.map(name).join(', ')}` : '';
  const quote = focus.text?.trim() && !focus.issue ? `\n\n> ${focus.text.trim().slice(0, 600).replace(/\n+/g, '\n> ')}` : '';
  return `Con foco en ${where}${chosen}.${quote}`;
}

export function renderRunFile(appName: string, s: RunSummary, inventory: Inventory): string {
  const name = (id: string) => inventory.funciones.find((f) => f.id === id)?.nombre ?? id;
  const lines = [
    `# Corrida ${s.runId} — ${appName}`,
    '',
    ...(s.focus ? [renderFocusLine(s.focus, name), ''] : []),
    ...(s.unfocused ? [`No exploré ninguna función: ${s.unfocused}.`, ''] : []),
    `Semilla \`${s.seed}\`. ${s.inventory.refreshed ? `Inventario refrescado (${s.inventory.added.length} funciones nuevas, ${s.inventory.retired.length} retiradas).` : 'Inventario sin cambios.'}`,
    '',
    '## Plan',
    '',
    '| Función | Motivo | Charter | Rol | Resultado |',
    '|---|---|---|---|---|',
    ...s.outcomes.map(
      (o) =>
        `| ${name(o.planned.functionId)} (\`${o.planned.functionId}\`) | ${o.planned.reason} | ${o.planned.charter} | ${o.planned.role} | ${o.status}${o.error ? `: ${o.error.replace(/\|/g, '/')}` : ''} |`,
    ),
    '',
  ];
  const tasks = s.outcomes.flatMap((o) => o.tareas.map((t) => ({ ...t, fn: o.planned.functionId })));
  if (tasks.length > 0) {
    lines.push('## Tareas intentadas', '', '| Función | Viewport | Tarea | Completada | Pasos |', '|---|---|---|---|---|');
    for (const t of tasks) lines.push(`| \`${t.fn}\` | ${t.viewport} | ${t.tarea.replace(/\|/g, '/')} | ${t.completada ? 'sí' : 'no'} | ${t.pasos} |`);
    lines.push('');
  }
  lines.push('## Propuestas', '');
  if (s.findings.length === 0)
    lines.push(s.deferred.length > 0 ? 'Ninguna todavía: lo encontrado espera al evaluador (abajo).' : 'Ninguna: nada de lo encontrado pasó el filtro.', '');
  for (const f of s.findings) lines.push(`- **${f.id}** (${f.tipo}, \`${f.gravedad}\`) ${f.titulo} — \`${f.funcion}\``);
  if (s.findings.length > 0) lines.push('');
  if (s.deferred.length > 0) {
    lines.push(
      '## Esperan a la próxima corrida',
      '',
      `El evaluador no los vio: la cuenta de Claude se quedó sin cuota. La próxima corrida de ${appName} los evalúa con los suyos.`,
      '',
    );
    for (const d of s.deferred) lines.push(`- ${d.titulo} (\`${d.funcion}\`)`);
    lines.push('');
  }
  if (s.discarded.length > 0) {
    lines.push('## Descartado', '');
    for (const d of s.discarded) lines.push(`- ${d.titulo} (\`${d.funcion}\`): ${d.motivo}`);
    lines.push('');
  }
  return lines.join('\n');
}
