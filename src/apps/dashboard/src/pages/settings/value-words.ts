import type { Words } from '@apps/dashboard/src/lib/words.js';

// What each setting is, in words; the server says its value and where it comes from.
// The words of the repos' integration say what a change is (#611).
export const settings = (words: Words): Record<string, [string, string, string]> => ({
  'dashboard.sessionDays': [
    'Duración de la sesión',
    'Cuánto dura una sesión del tablero antes de volver a entrar. Las que ya están abiertas no cambian.',
    'días',
  ],
  'portal.dailyLimit': ['Pedidos por día', 'Los que puede empezar cada persona del portal por día, salvo que su cuenta tenga otro tope.', 'pedidos'],
  'portal.atOnceLimit': [
    'Pedidos a la vez',
    'En cuántos pedidos de una persona con el rol Pedidos se trabaja a la vez antes de que pueda empezar otro. No cuentan los que esperan su respuesta o al equipo.',
    'pedidos',
  ],
  'portal.priorityDailyLimit': [
    'Prioritarios por día',
    'Los pedidos que cada persona del portal puede marcar como prioritarios al aprobarlos, por día. 0 apaga la opción.',
    'pedidos',
  ],
  'portal.sessionDays': ['Duración de la sesión del portal', 'Las sesiones que ya están abiertas no cambian.', 'días'],
  'portal.remindHours': [
    'Recordatorio de un pedido en espera',
    'Si la persona no responde, le llega un correo a estas horas del último mensaje que recibió. Igual o mayor que el vencimiento: no hay recordatorio.',
    'horas',
  ],
  'portal.expireHours': ['Vencimiento de un pedido en espera', 'Sin respuesta, el pedido se cancela solo a estas horas del último mensaje.', 'horas'],
  'tick.intervalMinutes': [
    'Cada cuánto corre el tick',
    'La conciliación de todos los repositorios, contada desde la hora en punto (30: a las :00 y a las :30). Solo con la base de datos: sin ella, la frecuencia la decide el cron.',
    'min',
  ],
  'tick.concurrency': [
    'Tareas por repositorio',
    'Las que corren juntas en cada repositorio, de todos los flujos (issues, reviews, /spike, novedades, exploración). Cada repositorio tiene su propia cola, y puede tener su número en Repositorios.',
    'a la vez',
  ],
  'chat.maxLive': [
    'Conversaciones abiertas a la vez',
    'En toda la instalación, una por persona y conversación: cada una ocupa memoria del servidor. Con el cupo lleno se pausa la que lleva más tiempo quieta, y sigue donde quedó con su próximo mensaje.',
    'en total',
  ],
  'metrics.enabled': [
    'Métricas',
    'Cómo se mueve el trabajo, los pedidos del portal, la autonomía y el uso de la suscripción. La ven solo los administradores. Apagada, no aparece en el tablero y no corre lo que la alimenta: la revisión de la semana y la clasificación de lo que la review no vio.',
    '',
  ],
  'requests.inDashboard': [
    'Pedidos en el tablero',
    'Quien pide puede entrar al tablero con el rol Pedidos, que se da en Usuarios: solo ve lo suyo. El portal sigue igual. Apagado, ese rol no se puede dar ni entra al tablero.',
    '',
  ],
  'explore.timezone': ['Zona horaria', `La ventana nocturna, la fecha de cada corrida y la semana de su ${words.change.one}.`, ''],
  'explore.nightWindow': ['Ventana nocturna', 'HH:MM-HH:MM; puede cruzar la medianoche. Pasado el fin no empieza ninguna función nueva.', ''],
  'explore.functionsPerNight': [
    'Funciones por noche',
    'El presupuesto: usa el límite semanal de Claude de la cuenta, el mismo del trabajo de día.',
    'funciones',
  ],
  'preview.prepareData': ['Preparar datos para probar', `Un agente lee ${words.change.the} y deja los datos para probarlo, además de los seeds.`, ''],
  'preview.prepareDataAlways': [
    'Preparar datos siempre',
    `Aunque los pasos de prueba pidan solo los seeds base. Apagado, el agente corre solo cuando hace falta: si los pasos piden datos, si ${words.change.the} no los trae o si se pidió algo al levantarla.`,
    '',
  ],
  'preview.ttlMinutes': [
    'Cuánto vive una preview',
    `Desde que se levanta; después se pausa con sus datos. 0: hasta /preview stop o que se cierre ${words.change.the}.`,
    'min',
  ],
  'preview.maxPerWorkspace': ['Previews a la vez', 'Por workspace; con el cupo lleno, se pausa la más vieja.', 'por workspace'],
  'apps.maxUp': [
    'Aplicaciones a la vez',
    'En toda la instalación: previews, prototipos, reproducciones y exploraciones. Una preview pausa la más vieja; lo demás espera su turno.',
    'en total',
  ],
});
// The emails ronin sends the team (#174, stage 4), each person choosing theirs repo by repo.
