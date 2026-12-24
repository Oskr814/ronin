import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { ActionError } from '../actions/view.js';
import { refusedEdit, type TextEdit } from '../edit-text.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { editIssueAs } from '../issue-writes.js';
import { NO_ITEM } from '../routes/shared.js';
import { mayAct, type Person } from './acts.js';
import { itemContext } from './context.js';
import { offeredTo } from './detail.js';

// The title or the description of the item's issue or pull request, as the
// person (#1198). Only the chat asks for it: the page has no editor.

export async function editFor(person: Person, id: string, on: 'issue' | 'pr', edit: TextEdit): Promise<{ url: string }> {
  const ctx = await itemContext(person.access, id);
  if (!ctx) throw new DomainError(NO_ITEM.error, { status: 404 });
  const repo = ctx.entry.productRepo;
  mayAct(person, repo);

  const action = on === 'issue' ? 'edit-issue' : 'edit-pr';
  const { actions, why } = await offeredTo(ctx, { login: person.session.login, access: person.access });
  const number = (on === 'issue' ? ctx.detail.issue : ctx.detail.pr)?.number;
  if (number === undefined || !actions.some((a) => a.id === action)) throw new ActionError(why(action));

  const { login } = person.session;
  const done = on === 'issue' ? await editIssueAs(login, repo, number, edit) : await editPrAs(login, repo, number, edit);
  log.info(`tablero: ${login} cambió ${Object.keys(edit).join(' y ')} de ${repo}#${number}`);
  // Its text is on its page, and its title in the sidebar.
  expireItem(repo, [number], { files: false });
  expireGithub(repo);

  return done;
}

// Against what it says now, not what the page had: someone may have changed it.
async function editPrAs(login: string, repo: string, number: number, edit: TextEdit): Promise<{ url: string }> {
  const code = await codeOf(repo);
  const ref = code.change(number);
  const [as, change] = await Promise.all([personIdentity(login, code), code.code.getChange(ref)]);
  const refused = refusedEdit(change.body, edit);
  if (refused) throw new ActionError(refused);

  await code.code.updateChange(ref, edit, as);

  return { url: change.url };
}
