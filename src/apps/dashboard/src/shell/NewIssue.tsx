import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Words } from '../lib/words.js';
import { useWords } from './hooks.js';
import { TrackerFields } from './NewIssueFields.js';
import { RunPick } from '../lib/run-pick.js';
import { changed, closeNewIssue, linearRepos, md, repoShort, S, sendNewIssue, trackerOfRepo } from './state.js';

// A new issue (#100): created on GitHub as the person (never through
// Linear), and then, if asked, delegated to ronin (B5c) or with a /spike or
// /spec commented as them.
// In personal mode (#503) ronin's account is yours and it reads no
// comments: it's delegated, and a spike is asked later from Acciones.
// With the workspace's issues in another tracker (`tracker`, Linear), it's
// created there and is ronin's work at once; a /spec is asked without a
// comment, and there's no /spike.
function afterOptions(w: Words, personal: boolean, tracker: string | null): Array<[string, string, string]> {
  const none: [string, string, string] = [
    'none',
    'Solo crearlo',
    tracker ? `Queda en ${tracker} para quien lo tome.` : 'Queda en GitHub (y en Linear, por la sincronización) para quien lo tome.',
  ];
  const takes = `ronin lo toma enseguida: lo investiga, pregunta si le falta algo y abre ${w.change.a}.`;
  const spec: [string, string, string] = [
    'spec',
    'Pedir un spec',
    `ronin conversa contigo en el issue mientras escribe el spec; abres ${w.change.a} cuando quieras.`,
  ];
  if (personal) return [none, ['assign', 'Delegar a ronin', `${takes} Un spike se pide después, desde Acciones del issue.`]];
  if (tracker) return [none, ['assign', 'Delegar a ronin', takes], spec];
  return [
    none,
    ['assign', 'Delegar a ronin', takes],
    ['spike', 'Pedir un /spike', 'ronin investiga en solo lectura y agrega una sección de contexto al issue.'],
    spec,
  ];
}

export function NewIssue() {
  const words = useWords();
  const n = S.newIssue;
  const title = useRef<HTMLInputElement>(null);
  const open = Boolean(n);
  useEffect(() => {
    if (open) title.current?.focus();
  }, [open]);
  if (!n) return null;
  const w = words(n.repo);
  const tracker = trackerOfRepo(n.repo)?.label ?? null;
  const apps = (S.snap?.apps as Record<string, string[]> | undefined)?.[n.repo] ?? [];
  const set = (patch: Partial<typeof n>) => {
    Object.assign(n, patch);
    changed();
  };
  const preview = n.tab === 'preview';
  const command = n.after === 'spike' || n.after === 'spec';
  return createPortal(
    <div id="nlayer">
      <div
        className="scrim"
        onClick={(e) => {
          if ((e.target as HTMLElement).classList.contains('scrim')) closeNewIssue();
        }}
      >
        <div className="dlg dlg-new" role="dialog" aria-modal="true" aria-labelledby="ni-t">
          <h2 id="ni-t">Nuevo issue en {repoShort(n.repo)}</h2>
          <p className="help">
            {tracker ? (
              `Se crea en ${tracker} con la cuenta de su integración, con tu nombre en la descripción, y queda en ronin como un trabajo del workspace.`
            ) : (
              <>
                Se crea en GitHub a tu nombre ({S.snap?.me ?? ''}).
                {linearRepos().some((l) => l.repo === n.repo) ? ' Con la sincronización, aparece también en Linear.' : ''}
              </>
            )}
          </p>
          <label className="field">
            <span>Título</span>
            <input
              id="ni-title"
              ref={title}
              maxLength={256}
              autoComplete="off"
              placeholder="Qué pasa o qué hace falta"
              value={n.title}
              onChange={(e) => set({ title: e.target.value })}
            />
          </label>
          <div className="field">
            <div className="ni-tabs" role="tablist">
              <span>Descripción</span>
              <button role="tab" data-nitab="write" aria-selected={!preview} onClick={() => set({ tab: 'write' })}>
                Escribir
              </button>
              <button role="tab" data-nitab="preview" aria-selected={preview} onClick={() => set({ tab: 'preview' })}>
                Vista previa
              </button>
            </div>
            <textarea
              id="ni-body"
              rows={7}
              placeholder="Contexto, pasos para reproducirlo, qué se espera. Acepta markdown."
              hidden={preview}
              value={n.body}
              onChange={(e) => set({ body: e.target.value })}
            />
            <div
              className="md ni-prev"
              id="ni-prev"
              hidden={!preview}
              dangerouslySetInnerHTML={preview ? { __html: n.body.trim() ? md(n.body, n.repo) : '<p class="note">Sin descripción.</p>' } : undefined}
            />
          </div>
          <TrackerFields n={n} />
          <fieldset className="ni-after">
            <legend>Después de crearlo</legend>
            {afterOptions(w, S.snap?.install?.takes === 'delegated', tracker).map(([id, label, help]) => (
              <label key={id} className="check">
                <input type="radio" name="ni-after" value={id} checked={n.after === id} onChange={() => set({ after: id })} />
                <span>
                  {label}
                  <small>{help}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {n.after === 'assign' ? (
            <div className="ni-run">
              <RunPick key={n.repo} repo={n.repo} onPick={(run) => set({ run })} />
            </div>
          ) : null}
          <div className="ni-cmd" id="ni-cmd" hidden={!command}>
            {apps.length > 0 && (
              <label className="field">
                <span>Aplicación</span>
                <select id="ni-app" value={n.app} onChange={(e) => set({ app: e.target.value })}>
                  {apps.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="field">
              <span>Instrucción (opcional)</span>
              <input
                id="ni-instr"
                maxLength={500}
                autoComplete="off"
                placeholder="En qué fijarse"
                value={n.instruction}
                onChange={(e) => set({ instruction: e.target.value })}
              />
            </label>
            <div className="prev" hidden={Boolean(tracker)}>
              <div className="lbl">Comentas en el issue como {S.snap?.me ?? ''}</div>
              <code id="ni-line">
                {command
                  ? `@${S.snap?.ronin ?? 'ronin'} /${n.after}${n.app ? ` ${n.app}` : ''}${n.instruction.trim() ? ` ${n.instruction.trim().replace(/\s+/g, ' ')}` : ''}`
                  : ''}
              </code>
            </div>
          </div>
          <p className="bad" id="ni-err" hidden={!n.error}>
            {n.error ?? ''}
          </p>
          <div className="foot-d">
            <button className="btn-s" id="ni-no" onClick={closeNewIssue}>
              Cancelar
            </button>
            <button
              className="btn-s primary"
              id="ni-yes"
              disabled={n.sending || !n.title.trim() || (command && apps.length > 0 && !n.app)}
              onClick={() => void sendNewIssue()}
            >
              {n.sending ? 'Creando…' : n.after === 'assign' ? 'Crear y delegar a ronin' : command ? `Crear y pedir /${n.after}` : 'Crear issue'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
