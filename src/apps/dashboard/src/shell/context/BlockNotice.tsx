import type { ChatBlockView } from '@apps/dashboard/src/lib/chat/api.js';
import { FailingChecks } from '@apps/dashboard/src/lib/CheckName.js';
import { short } from '@ui/time.js';

// ronin says it in the conversation (#1085): what stopped it, in bold and
// red, why, and what it needs, by the kind of block (BlockCause). Drawn while
// the work is blocked, where it blocked among the messages; taken up again,
// it isn't there.

const CHECKS = 'Si los checks fallaron por algo de afuera, puedo relanzarlos. Si no, dime qué hacer.';

const NEEDS: Record<string, string> = {
  needs_info: 'Si me respondes aquí, anoto tu respuesta y retomo. Si lo que falta es más que una respuesta, puedo convertirlo en spec.',
  empty_checklist: 'El plan quedó vacío. Puedo volver a intentarlo, o convertirlo en spec.',
  checks_failing: CHECKS,
  same_failure: CHECKS,
  not_converging: CHECKS,
  checks_never_reported: CHECKS,
  exception: 'Si lo que falló ya se resolvió, puedo volver a intentarlo.',
};

const SAY = 'Dime aquí qué hacer y lo retomo.';

const since = (at: string) => {
  const ago = short(Date.now() - Date.parse(at));

  return ago === 'recién' ? ago : `hace ${ago}`;
};

export function BlockNotice({ block }: { block: ChatBlockView }) {
  return (
    <div className="msg ai blocked" role="status">
      <div className="body">
        <div className="bubble">
          <div className="md">
            <p>
              <b className="blk">Bloqueado</b>
              {block.at ? ` ${since(block.at)}` : ''}.{block.reason ? ` ${block.reason}` : ''}
            </p>
            {block.checks?.length ? <FailingChecks checks={block.checks} /> : null}
            {block.excerpt && <blockquote>{block.excerpt}</blockquote>}
            <p>{(block.cause && NEEDS[block.cause]) ?? SAY}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
