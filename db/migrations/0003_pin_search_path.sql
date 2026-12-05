-- Supabase advisor 0011 (function_search_path_mutable): pin search_path so callers cannot redirect name resolution.
alter function network_matches(network_id, environment_id) set search_path = '';
alter function reject_delete() set search_path = '';
alter function append_only() set search_path = '';
alter function axiom_private.current_user_id() set search_path = '';
