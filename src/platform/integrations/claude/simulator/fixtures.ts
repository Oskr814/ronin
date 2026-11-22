// The stream-json `claude -p --output-format stream-json --verbose` prints,
// in the shapes real runs print them (the limit, as claude 2.1 printed it
// in ronin's own transcripts), with made-up content. What the Claude agent reads of them: the session, the
// steps, the usage of the account, the limit, the result.

const epoch = (iso: string) => Math.floor(Date.parse(iso) / 1000);

export function init(sessionId: string): string {
  return JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-opus-5-5', tools: ['Bash', 'Read', 'Edit'] });
}

// The account's windows, near the start of every run.
export function rateLimitEvent(opts: { fiveHour: number; sevenDay: number; resetsFiveHour: string; resetsSevenDay: string; status?: string }): string {
  return JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: opts.status ?? 'allowed',
      unifiedWindows: {
        five_hour: { utilization: opts.fiveHour, resetsAt: epoch(opts.resetsFiveHour) },
        seven_day: { utilization: opts.sevenDay, resetsAt: epoch(opts.resetsSevenDay) },
      },
    },
  });
}

// The account ran out: the window and when it resets.
export function rejectedEvent(resetsAt: string, window: 'five_hour' | 'seven_day' = 'five_hour'): string {
  return JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: { status: 'rejected', resetsAt: epoch(resetsAt), rateLimitType: window, overageStatus: 'rejected' },
  });
}

export function says(text: string): string {
  return JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }] } });
}

export function toolUse(name: string, input: Record<string, unknown>): string {
  return JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_1', name, input }] } });
}

// The message claude makes up itself when the API says the limit is hit
// (model <synthetic>), with the 429 behind it.
export function syntheticLimit(text = "You've hit your session limit · resets 11:40am (UTC)"): string {
  return JSON.stringify({
    type: 'assistant',
    message: { model: '<synthetic>', content: [{ type: 'text', text }] },
    error: 'rate_limit',
    isApiErrorMessage: true,
    apiError: 'usage_limit_reached',
    apiErrorStatus: 429,
  });
}

export function result(opts: { text: string; sessionId: string; costUsd?: number; isError?: boolean }): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: opts.isError ?? false,
    result: opts.text,
    session_id: opts.sessionId,
    total_cost_usd: opts.costUsd ?? 0.12,
    num_turns: 3,
    usage: { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 },
  });
}
