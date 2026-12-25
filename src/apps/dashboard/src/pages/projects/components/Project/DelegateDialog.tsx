import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { DelegatePick, type PickedBase, type PickedRun } from '@apps/dashboard/src/pages/item/components/Actions/DelegatePick.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { RepoPick } from '@apps/dashboard/src/pages/item/components/Actions/RepoPick.js';
import { OrderField } from './OrderField.js';
import { checkIssues, delegateIssues } from './order-api.js';
import { counted, type PageIssue, type ProjectPage } from './model.js';

// The notice of their order is at the top, and what was marked may be far
// below: the page scrolls on a phone, and its list on a wider screen.
function toTop() {
  for (const el of [document.scrollingElement, document.getElementById('doc')]) if (el) el.scrollTop = 0;
}

// Delegates what's marked at once. It reads them again in the tracker
// first: what changed since the page was read stays out, and says why.
export function DelegateDialog({
  p,
  asked,
  onClose,
  onMark,
  onRead,
}: {
  p: ProjectPage;
  asked: PageIssue[];
  onClose: () => void;
  onMark: (items: ReadonlySet<string>) => void;
  onRead: () => void;
}) {
  const shell = useShell();
  const session = useSession();
  const w = useWords()(p.repo);
  // The ones it opened with: the page may read again behind it.
  const [items] = useState(asked);
  const [base, setBase] = useState<PickedBase | null>(null);
  const [run, setRun] = useState<PickedRun | null>(null);
  // Where they're worked on: what the workspace has, once more than one.
  const [picked, setPicked] = useState('');
  const [said, setSaid] = useState('');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useQuery({
    queryKey: ['delegate-check', p.id, items.map((i) => i.item).join(), picked],
    queryFn: () => checkIssues(p.id, items, picked),
    placeholderData: keepPreviousData,
    gcTime: 0,
    retry: false,
  });
  const repos = check.data?.repos ?? [];
  const repo = picked || check.data?.repo || '';
  const changed = check.data?.changed ?? [];
  const going = items.filter((i) => !changed.some((c) => c.item === i.item));
  const n = going.length;
  const theirs = going.filter((i) => i.assignee);
  const ready = Boolean(check.data) && !check.isPlaceholderData && n > 0 && Boolean(repo) && Boolean(base?.valid) && !sending;
  const close = () => {
    if (sending) return;
    if (changed.length) {
      onMark(new Set(going.map((i) => i.item)));
      onRead();
    }
    onClose();
  };

  async function send() {
    if (!ready) return;
    setSending(true);
    setError(null);
    try {
      const done = await delegateIssues(p.id, going, {
        repo,
        ...(base && base.name !== base.root ? { base: base.name } : {}),
        run,
        text,
        said: n > 1 ? said : '',
      });
      shell.toast(
        done.failed.length
          ? `Delegados ${counted(done.done, w.issue)}. ${done.failed.map((f) => `${f.key}: ${f.why}`).join(' ')}`
          : `Delegados: ${counted(done.done, w.issue)}.`,
      );
      onMark(new Set(done.failed.map((f) => f.item)));
      onRead();
      onClose();
      toTop();
    } catch (e) {
      setError(`No se pudo delegar: ${(e as Error).message}`);
      setSending(false);
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  const keys = going.map((i) => shortKey(i.key));
  const listed = keys.length > 5 ? `${keys.slice(0, 5).join(', ')} y ${keys.length - 5} más` : keys.join(', ');
  return (
    <div
      className="scrim"
      onClick={(e) => {
        if ((e.target as HTMLElement).classList.contains('scrim')) close();
      }}
    >
      <div className="dlg dg-epic" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
        <h2 id="dlg-t">{n ? `Delegar ${counted(n, w.issue)}` : 'Nada que delegar'}</h2>
        <p className="help">
          Cada uno es un trabajo aparte, con su {w.change.one}. Si uno no queda claro, se pregunta en ese {w.issue.one} antes de tocar código.
        </p>
        {changed.length ? (
          <div className="sum">
            <div className="sumh">
              {changed.length === 1 ? '1 cambió' : `${changed.length} cambiaron`} en {p.trackerName} y {changed.length === 1 ? 'queda' : 'quedan'} fuera
            </div>
            <ul>
              {changed.map((c) => (
                <li key={c.item}>
                  <span className="id">{c.key}</span>
                  <span className="t">{c.why}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {theirs.length ? (
          <p className="help">
            {theirs.map((i) => `${shortKey(i.key)} está a nombre de ${i.assignee}`).join(', ')} en {p.trackerName}.
          </p>
        ) : null}
        {repos.length > 1 ? (
          <RepoPick repos={repos} value={repo} onPick={setPicked} />
        ) : (
          <div className="field dg-row">
            <span>Repositorio</span>
            <b className="dg-repo">{repo || p.repo}</b>
          </div>
        )}
        {repo ? <DelegatePick key={repo} item={items[0].item} repo={repo} onBase={setBase} onRun={setRun} /> : null}
        {n > 1 && repo ? <OrderField key={`${repo} ${n}`} p={p} going={going} repo={repo} text={said} onText={setSaid} /> : null}
        <label className="field">
          <span>Contexto (opcional): queda como comentario tuyo en cada {w.issue.one}</span>
          <textarea
            rows={3}
            maxLength={4000}
            placeholder="Por ejemplo: usen el proveedor de pagos que ya está configurado"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="prev">
          <div className="lbl" aria-live="polite">
            {check.isPending
              ? `Comprobando en ${p.trackerName} que sigan igual…`
              : n
                ? `Como ${session.me}, delegas ${listed}${base ? `, desde ${base.name}` : ''}.`
                : 'Ninguno de los marcados sigue por hacer.'}
          </div>
        </div>
        {check.error || error ? (
          <p className="bad" role="alert">
            {error ?? `No se pudo comprobar en ${p.trackerName}: ${check.error!.message}`}{' '}
            {check.error ? (
              <button className="btn-s" onClick={() => void check.refetch()}>
                Volver a intentar
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="foot-d">
          <span className="kbd-hint">
            <kbd>Ctrl</kbd> <kbd>Enter</kbd> para delegar
          </span>
          <button className="btn-s primary" disabled={!ready} onClick={() => void send()}>
            {sending ? 'Delegando…' : check.isPending ? 'Comprobando…' : 'Delegar'}
          </button>
          <button className="btn-s" disabled={sending} onClick={close}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
