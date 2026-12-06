import { config } from '../config/config.js';

// Whether ronin can be assigned an issue or a pull request: not as a GitHub
// App (#610), whose bot can't be: then its spec PRs are found by their
// author. An issue is handed to ronin by delegating it in the model (#838).
export const roninAssignable = () => !config.githubApp?.login;
