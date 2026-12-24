import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

// The agents' programs (#1381): installed by ronin, not in its image. None
// where it doesn't install them (by hand, the demo): the pages then say
// nothing of it.

const load = () => ok(client.api.programs.$get());
const KEY = ['programs'];

export type Programs = Awaited<ReturnType<typeof load>>;
export type Program = Programs['programs'][number];

export const isGoing = (p: Pick<Program, 'step'>) => p.step === 'installing' || p.step === 'checking';

// Often while one installs, for its bar; seldom once they're all there.
const every = (programs: Program[]) => {
  if (programs.some(isGoing)) return 500;

  return programs.some((p) => p.step !== 'installed' && p.used) ? 3_000 : 30_000;
};

export function usePrograms() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: load, refetchInterval: (q) => every(q.state.data?.programs ?? []) });
  const put = async (sent: Promise<Programs>) => {
    const next = await sent;
    queryClient.setQueryData(KEY, next);
    await queryClient.invalidateQueries({ queryKey: KEY });
  };

  return {
    programs: query.data?.programs ?? [],
    of: (kind: string) => query.data?.programs.find((p) => p.kind === kind),
    install: (kind: string) => put(ok(client.api.programs[':kind'].install.$post({ param: { kind } }))),
    cancel: (kind: string) => put(ok(client.api.programs[':kind'].cancel.$post({ param: { kind } }))),
  };
}
