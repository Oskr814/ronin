<!--
Template used by the supervisor to generate a spec's tracking issue.
{{...}} placeholders are filled in when the issue is created via `gh issue create`.
Don't hand-edit an existing issue's body against this shape — change the template instead.
-->

## Spec

{{spec_links}}

<!-- One link per .md file the spec PR added under the configured spec dir
     (e.g. a design doc plus one or more plan docs) — see
     getSpecPathsFromPr in src/github.ts. All of them are context for
     planning, not just the first one. -->

## Partes

<!-- ronin writes the checklist here from the work's tasks, once the plan
     leaves them: one line per slice, checked off once its PR is merged,
     with "#<number>" once the PR is open. It's a reflection of ronin's
     model (src/platform/integrations/github/checklist.ts): an edit by hand
     is replaced on the next one. -->

## Blocker

_(empty while there is no blocker)_

<!-- Filled in with the concrete reason and the relevant link (PR, e2e log,
     review comment) at the same moment the `ronin:blocked` label is
     applied. Never leave the label set without this section filled in. -->
