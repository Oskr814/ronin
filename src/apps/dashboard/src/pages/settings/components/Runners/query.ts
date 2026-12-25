import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

const load = (slug: string) => ok(client.api.settings.workspaces[':slug'].runners.$get({ param: { slug } }));
const key = (slug: string) => ['settings', 'runners', slug];

export type RunnersData = Awaited<ReturnType<typeof load>>;
export type Runner = RunnersData['runners'][number];
export type Central = RunnersData['central'];

// How each machine is, read again while the page is open: more often while
// one is about to join or installs its agent (#1381).
export function useRunners(slug: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: key(slug),
    queryFn: () => load(slug),
    refetchInterval: (q) => {
      const runners = q.state.data?.runners ?? [];
      if (runners.some((r) => r.state === 'connected' && (r.machine?.program || r.machine?.update?.state === 'going'))) return 2_000;

      return runners.some((r) => r.state === 'waiting' && r.codeUntil) ? 3_000 : 15_000;
    },
  });
  const put = ({ url, takesRuns, central, version, runners }: RunnersData) =>
    queryClient.setQueryData(key(slug), { url, takesRuns, central, version, runners });

  return { ...query, put };
}
