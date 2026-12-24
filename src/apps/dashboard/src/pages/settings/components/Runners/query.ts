import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

const load = (slug: string) => ok(client.api.settings.workspaces[':slug'].runners.$get({ param: { slug } }));
const key = (slug: string) => ['settings', 'runners', slug];

export type RunnersData = Awaited<ReturnType<typeof load>>;
export type Runner = RunnersData['runners'][number];
export type Central = RunnersData['central'];

// How each machine is, read again while the page is open: more often while
// one is about to join.
export function useRunners(slug: string) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: key(slug),
    queryFn: () => load(slug),
    refetchInterval: (q) => (q.state.data?.runners.some((r) => r.state === 'waiting' && r.codeUntil) ? 3_000 : 15_000),
  });
  const put = ({ url, takesRuns, central, runners }: RunnersData) => queryClient.setQueryData(key(slug), { url, takesRuns, central, runners });

  return { ...query, put };
}
