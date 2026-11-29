import { chars, citedBy, noteLines, source, type Detail } from '@apps/dashboard/src/pages/meetings/model.js';

export function Notes({ d }: { d: Detail }) {
  const by = citedBy(d);
  const path = `/api/meetings/${d.number}/original`;
  return (
    <>
      {d.original ? (
        <div className="reu-src">
          <span className="fi">{d.source.kind === 'docx' ? 'DOCX' : d.source.kind === 'pdf' ? 'PDF' : 'TXT'}</span>
          <div>
            <span className="nm">{d.source.name ?? ''}</span>
            <small>
              {source(d)} · {chars(d.chars)}
            </small>
          </div>
          <a className="btn-s" href={path} download>
            Descargar original
          </a>
        </div>
      ) : (
        <p className="m pd-note">Pegadas en el tablero · {chars(d.chars)}.</p>
      )}
      <div className="reu-notes">
        {noteLines(d.text).map((line, i) => {
          const tags = by[i + 1];
          return (
            <div key={i} className={`reu-line ${tags ? 'cited' : ''}`} id={`reu-l${i + 1}`}>
              <span className="n">{i + 1}</span>
              <span className="t">
                {line}
                {tags && <span className="tags">{[...tags].join(', ')}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
