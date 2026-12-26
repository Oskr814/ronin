import type { Migration } from 'kysely/migration';
import * as m0001 from './0001_ajustes.js';
import * as m0002 from './0002_despliegues.js';
import * as m0003 from './0003_reuniones.js';
import * as m0004 from './0004_portal.js';
import * as m0005 from './0005_jobs.js';
import * as m0006 from './0006_locks.js';
import * as m0007 from './0007_estado_local.js';
import * as m0008 from './0008_corridas.js';
import * as m0009 from './0009_cuota.js';
import * as m0010 from './0010_api_fallback.js';
import * as m0011 from './0011_commands.js';
import * as m0012 from './0012_finding_decisions.js';
import * as m0013 from './0013_deploy_notified.js';
import * as m0014 from './0014_portal_updates.js';
import * as m0015 from './0015_announced_releases.js';
import * as m0016 from './0016_dashboard_tokens.js';
import * as m0017 from './0017_slot_turns.js';
import * as m0018 from './0018_pr_presentations.js';
import * as m0019 from './0019_presentation_questions.js';
import * as m0020 from './0020_claude_account_tokens.js';
import * as m0021 from './0021_dashboard_sessions.js';
import * as m0022 from './0022_own_model.js';
import * as m0023 from './0023_outbox_entity.js';
import * as m0024 from './0024_quotas.js';
import * as m0025 from './0025_drop_api_budgets.js';
import * as m0026 from './0026_external_ref_kinds.js';
import * as m0027 from './0027_change_draft.js';
import * as m0028 from './0028_change_attempts.js';
import * as m0029 from './0029_issues_by_hand.js';
import * as m0030 from './0030_one_project_per_repo.js';
import * as m0031 from './0031_work_key_and_body.js';
import * as m0032 from './0032_run_work.js';
import * as m0033 from './0033_linear_personal.js';
import * as m0034 from './0034_command_work.js';
import * as m0035 from './0035_person_accounts.js';
import * as m0036 from './0036_project_archived.js';
import * as m0037 from './0037_team.js';
import * as m0038 from './0038_person_login.js';
import * as m0039 from './0039_member_workspaces.js';
import * as m0040 from './0040_workspace_agent.js';
import * as m0041 from './0041_reflect_on_tracker.js';
import * as m0042 from './0042_work_outcomes.js';
import * as m0043 from './0043_autonomy_levels.js';
import * as m0044 from './0044_skill_instructions.js';
import * as m0045 from './0045_improvement_proposals.js';
import * as m0046 from './0046_live_sessions.js';
import * as m0047 from './0047_live_control.js';
import * as m0048 from './0048_live_leftovers.js';
import * as m0049 from './0049_workspace_slug_aliases.js';
import * as m0050 from './0050_spec_sessions.js';
import * as m0051 from './0051_spec_pull_request.js';
import * as m0052 from './0052_follows.js';
import * as m0053 from './0053_spec_prototypes.js';
import * as m0054 from './0054_tacit_window.js';
import * as m0055 from './0055_settings_in_code.js';
import * as m0056 from './0056_team_roles_only.js';
import * as m0057 from './0057_block_cause.js';
import * as m0058 from './0058_metrics_items.js';
import * as m0059 from './0059_change_autonomy.js';
import * as m0060 from './0060_change_releases.js';
import * as m0061 from './0061_drop_model_import.js';
import * as m0062 from './0062_presentation_session.js';
import * as m0063 from './0063_pr_companion.js';
import * as m0064 from './0064_light_presentation.js';
import * as m0065 from './0065_pr_previews.js';
import * as m0066 from './0066_pr_changes.js';
import * as m0067 from './0067_pr_change_context.js';
import * as m0068 from './0068_pr_question_thread.js';
import * as m0069 from './0069_spec_prototype_html.js';
import * as m0070 from './0070_spec_prototype_asks.js';
import * as m0071 from './0071_change_linked_by.js';
import * as m0072 from './0072_tracker_projects.js';
import * as m0073 from './0073_pr_flags.js';
import * as m0074 from './0074_branch_names.js';
import * as m0075 from './0075_finding_issues.js';
import * as m0076 from './0076_drop_dashboard_tokens.js';
import * as m0077 from './0077_finding_issue_fingerprint.js';
import * as m0078 from './0078_agent_models.js';
import * as m0079 from './0079_pr_visits.js';
import * as m0080 from './0080_pr_change_into.js';
import * as m0081 from './0081_claude_account_profiles.js';
import * as m0082 from './0082_pr_question_resolved.js';
import * as m0083 from './0083_task_detail.js';
import * as m0084 from './0084_external_ref_key.js';
import * as m0085 from './0085_conversations.js';
import * as m0086 from './0086_chat_actions.js';
import * as m0087 from './0087_chat_offered.js';
import * as m0088 from './0088_chat_action_held.js';
import * as m0089 from './0089_spec_chat_actions.js';
import * as m0090 from './0090_drop_cost.js';
import * as m0091 from './0091_chat_gaps.js';
import * as m0092 from './0092_pr_findings.js';
import * as m0093 from './0093_presentation_focus.js';
import * as m0094 from './0094_presentation_since.js';
import * as m0095 from './0095_finding_answers.js';
import * as m0096 from './0096_process_marks.js';
import * as m0097 from './0097_chat_mode_default.js';
import * as m0098 from './0098_preview_vars.js';
import * as m0099 from './0099_rename_prepare_data_skill.js';
import * as m0100 from './0100_spec_message_questions.js';
import * as m0101 from './0101_chat_parts.js';
import * as m0102 from './0102_staged_changes.js';
import * as m0103 from './0103_staged_review.js';
import * as m0104 from './0104_staged_presentation.js';
import * as m0105 from './0105_spec_repo.js';
import * as m0106 from './0106_model_levels.js';
import * as m0107 from './0107_run_level.js';
import * as m0108 from './0108_spec_approval.js';
import * as m0109 from './0109_staged_review_findings.js';
import * as m0110 from './0110_staged_on_pr.js';
import * as m0111 from './0111_chat_connection.js';
import * as m0112 from './0112_model_projects.js';
import * as m0113 from './0113_repo_reads.js';
import * as m0114 from './0114_item_docs.js';
import * as m0115 from './0115_watch.js';
import * as m0116 from './0116_stale_projects.js';
import * as m0117 from './0117_run_cancel.js';
import * as m0118 from './0118_finding_detail.js';
import * as m0119 from './0119_runners.js';
import * as m0120 from './0120_runner_runs.js';
import * as m0121 from './0121_message_hold.js';
import * as m0122 from './0122_runner_run_calls.js';
import * as m0123 from './0123_central_runs.js';
import * as m0124 from './0124_finished_projects.js';
import * as m0125 from './0125_task_covers.js';
import * as m0126 from './0126_chosen_models.js';
import * as m0127 from './0127_run_changes.js';
import * as m0128 from './0128_users_jira.js';
import * as m0129 from './0129_work_groups.js';
import * as m0130 from './0130_review_asks.js';
import * as m0131 from './0131_seen_versions.js';
import * as m0132 from './0132_command_runs.js';
import * as m0133 from './0133_command_stages.js';
import * as m0134 from './0134_request_chat.js';

// Every migration, in order, by name. Listed here rather than read from the
// folder: they're compiled into dist like the rest, and a missing one is a
// type error, not a surprise at startup. A migration is never edited once
// merged: a change is a new one.
export const migrations: Record<string, Migration> = {
  '0001_ajustes': m0001,
  '0002_despliegues': m0002,
  '0003_reuniones': m0003,
  '0004_portal': m0004,
  '0005_jobs': m0005,
  '0006_locks': m0006,
  '0007_estado_local': m0007,
  '0008_corridas': m0008,
  '0009_cuota': m0009,
  '0010_api_fallback': m0010,
  '0011_commands': m0011,
  '0012_finding_decisions': m0012,
  '0013_deploy_notified': m0013,
  '0014_portal_updates': m0014,
  '0015_announced_releases': m0015,
  '0016_dashboard_tokens': m0016,
  '0017_slot_turns': m0017,
  '0018_pr_presentations': m0018,
  '0019_presentation_questions': m0019,
  '0020_claude_account_tokens': m0020,
  '0021_dashboard_sessions': m0021,
  '0022_own_model': m0022,
  '0023_outbox_entity': m0023,
  '0024_quotas': m0024,
  '0025_drop_api_budgets': m0025,
  '0026_external_ref_kinds': m0026,
  '0027_change_draft': m0027,
  '0028_change_attempts': m0028,
  '0029_issues_by_hand': m0029,
  '0030_one_project_per_repo': m0030,
  '0031_work_key_and_body': m0031,
  '0032_run_work': m0032,
  '0033_linear_personal': m0033,
  '0034_command_work': m0034,
  '0035_person_accounts': m0035,
  '0036_project_archived': m0036,
  '0037_team': m0037,
  '0038_person_login': m0038,
  '0039_member_workspaces': m0039,
  '0040_workspace_agent': m0040,
  '0041_reflect_on_tracker': m0041,
  '0042_work_outcomes': m0042,
  '0043_autonomy_levels': m0043,
  '0044_skill_instructions': m0044,
  '0045_improvement_proposals': m0045,
  '0046_live_sessions': m0046,
  '0047_live_control': m0047,
  '0048_live_leftovers': m0048,
  '0049_workspace_slug_aliases': m0049,
  '0050_spec_sessions': m0050,
  '0051_spec_pull_request': m0051,
  '0052_follows': m0052,
  '0053_spec_prototypes': m0053,
  '0054_tacit_window': m0054,
  '0055_settings_in_code': m0055,
  '0056_team_roles_only': m0056,
  '0057_block_cause': m0057,
  '0058_metrics_items': m0058,
  '0059_change_autonomy': m0059,
  '0060_change_releases': m0060,
  '0061_drop_model_import': m0061,
  '0062_presentation_session': m0062,
  '0063_pr_companion': m0063,
  '0064_light_presentation': m0064,
  '0065_pr_previews': m0065,
  '0066_pr_changes': m0066,
  '0067_pr_change_context': m0067,
  '0068_pr_question_thread': m0068,
  '0069_spec_prototype_html': m0069,
  '0070_spec_prototype_asks': m0070,
  '0071_change_linked_by': m0071,
  '0072_tracker_projects': m0072,
  '0073_pr_flags': m0073,
  '0074_branch_names': m0074,
  '0075_finding_issues': m0075,
  '0076_drop_dashboard_tokens': m0076,
  '0077_finding_issue_fingerprint': m0077,
  '0078_agent_models': m0078,
  '0079_pr_visits': m0079,
  '0080_pr_change_into': m0080,
  '0081_claude_account_profiles': m0081,
  '0082_pr_question_resolved': m0082,
  '0083_task_detail': m0083,
  '0084_external_ref_key': m0084,
  '0085_conversations': m0085,
  '0086_chat_actions': m0086,
  '0087_chat_offered': m0087,
  '0088_chat_action_held': m0088,
  '0089_spec_chat_actions': m0089,
  '0090_drop_cost': m0090,
  '0091_chat_gaps': m0091,
  '0092_pr_findings': m0092,
  '0093_presentation_focus': m0093,
  '0094_presentation_since': m0094,
  '0095_finding_answers': m0095,
  '0096_process_marks': m0096,
  '0097_chat_mode_default': m0097,
  '0098_preview_vars': m0098,
  '0099_rename_prepare_data_skill': m0099,
  '0100_spec_message_questions': m0100,
  '0101_chat_parts': m0101,
  '0102_staged_changes': m0102,
  '0103_staged_review': m0103,
  '0104_staged_presentation': m0104,
  '0105_spec_repo': m0105,
  '0106_model_levels': m0106,
  '0107_run_level': m0107,
  '0108_spec_approval': m0108,
  '0109_staged_review_findings': m0109,
  '0110_staged_on_pr': m0110,
  '0111_chat_connection': m0111,
  '0112_model_projects': m0112,
  '0113_repo_reads': m0113,
  '0114_item_docs': m0114,
  '0115_watch': m0115,
  '0116_stale_projects': m0116,
  '0117_run_cancel': m0117,
  '0118_finding_detail': m0118,
  '0119_runners': m0119,
  '0120_runner_runs': m0120,
  '0121_message_hold': m0121,
  '0122_runner_run_calls': m0122,
  '0123_central_runs': m0123,
  '0124_finished_projects': m0124,
  '0125_task_covers': m0125,
  '0126_chosen_models': m0126,
  '0127_run_changes': m0127,
  '0128_users_jira': m0128,
  '0129_work_groups': m0129,
  '0130_review_asks': m0130,
  '0131_seen_versions': m0131,
  '0132_command_runs': m0132,
  '0133_command_stages': m0133,
  '0134_request_chat': m0134,
};
