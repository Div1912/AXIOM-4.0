-- Phase 04.04: non-destructive wallet disablement/labels and optional obligation-to-objective linking.
alter table wallets add column if not exists disabled_at timestamptz;
alter table wallets add column if not exists label text check (label is null or length(trim(label)) between 1 and 80);

alter table obligations add column if not exists objective_id uuid;
alter table obligations drop constraint if exists obligations_objective_fk;
alter table obligations add constraint obligations_objective_fk
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id);
create index if not exists obligations_objective_idx on obligations (workspace_id, objective_id);
