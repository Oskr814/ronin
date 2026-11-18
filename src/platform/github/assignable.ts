import { config } from '../config/config.js';

// Whether ronin can be assigned an issue or a pull request: not as a GitHub
// App (#610), whose bot can't be. Then what's handed to ronin is delegated
// in the model, and its spec PRs are found by their author.
export const roninAssignable = () => !config.githubApp?.login;

// The assignees that hand an issue to ronin: none as a GitHub App (#610).
export const roninAssignees = (): string[] => (roninAssignable() ? [config.githubLogin] : []);
