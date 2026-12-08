-- Phase 53:
-- 1. Add started_at to project_milestones and preserve planned start_date on auto-start
-- 2. Enforce full 1-to-1 (1 output document = 1 milestone) in project creation, Edit Outputs,
--    approved scope changes, and normalize existing Pra-Tender & On Submission Tender phases.

begin;

-- ============================================================================
-- 1. Actual start timestamp (started_at) & future-start guards
-- ============================================================================
alter table public.project_milestones add column if not exists started_at timestamptz;

update public.project_milestones
set started_at = coalesce(started_at, updated_at, created_at)
where status = 'IN_PROGRESS' and started_at is null;

create or replace function public.keep_future_milestone_unstarted()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
  v_jakarta_today date := (pg_catalog.now() at time zone 'Asia/Jakarta')::date;
begin
  if new.status = 'IN_PROGRESS' then
    if new.started_at is null then
      if new.start_date is not null and new.start_date > v_jakarta_today then
        if TG_OP = 'INSERT' or old.status = 'CREATED' then
          new.status := 'CREATED';
        end if;
      else
        new.started_at := pg_catalog.now();
      end if;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.keep_future_milestone_unstarted() from public, anon, authenticated;

create or replace function public.start_parallel_milestone(p_milestone_id uuid, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_p public.projects%rowtype;
  v_m public.project_milestones%rowtype;
  v_role text;
  v_actor public.users%rowtype;
begin
  select p.* into v_p from public.projects p join public.project_milestones m on m.project_id = p.id where m.id = p_milestone_id for update of p;
  select * into v_m from public.project_milestones where id = p_milestone_id for update;
  if not found then raise exception 'Milestone not found' using errcode = '22023'; end if;
  select * into v_actor from public.users where id = p_actor_id and is_active;
  select default_role into v_role from public.workflow_stages where id = v_m.workflow_stage_id;
  if v_actor.id is null or not (v_role = 'SALES' and v_actor.role = 'SALES' and v_p.sales_id = p_actor_id
    or v_role = 'SA' and v_actor.role in ('SA', 'HEAD_SA') and coalesce(v_m.pic_id, v_p.pic_id) = p_actor_id
    or v_role = 'HEAD_SA' and v_actor.role = 'HEAD_SA') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if v_p.status <> 'ACTIVE' or coalesce(v_p.is_postponed, false) or v_m.phase_id is distinct from v_p.active_phase_id or v_p.pic_id is null then
    raise exception 'Project is not ready' using errcode = '55000';
  end if;
  if not exists (select 1 from public.project_plan_approvals a where a.project_id = v_p.id and a.phase_id is not distinct from v_p.active_phase_id and a.status = 'APPROVED') then
    raise exception 'Approved project plan required' using errcode = '55000';
  end if;
  if v_m.start_date is null or v_m.start_date > (pg_catalog.now() at time zone 'Asia/Jakarta')::date then
    raise exception 'Start date has not arrived' using errcode = '55000';
  end if;
  if v_role = 'SALES'
    and not exists (select 1 from public.project_milestones later where later.project_id = v_p.id and later.phase_id is not distinct from v_p.active_phase_id and later.step_order > v_m.step_order)
    and exists (select 1 from public.project_milestones m where m.project_id = v_p.id and m.phase_id is not distinct from v_p.active_phase_id and m.id <> v_m.id and m.status not in ('COMPLETED', 'APPROVED')) then
    raise exception 'Other milestones must be completed first' using errcode = '55000';
  end if;
  if v_m.status = 'IN_PROGRESS' then
    return jsonb_build_object('id', v_m.id, 'status', v_m.status, 'changed', false);
  end if;
  if v_m.status <> 'CREATED' then
    raise exception 'Milestone cannot start' using errcode = '55000';
  end if;
  update public.project_milestones
  set status = 'IN_PROGRESS',
      started_at = coalesce(started_at, pg_catalog.now()),
      pic_id = case when v_role = 'SA' then coalesce(pic_id, v_p.pic_id) else pic_id end,
      updated_at = pg_catalog.now()
  where id = v_m.id;
  perform public.record_business_change(v_p.id, p_actor_id, 'MILESTONE_STARTED', 'MILESTONE', v_m.id, jsonb_build_object('status', 'CREATED'), jsonb_build_object('status', 'IN_PROGRESS'));
  return jsonb_build_object('id', v_m.id, 'status', 'IN_PROGRESS', 'changed', true);
end $$;

revoke all on function public.start_parallel_milestone(uuid, uuid) from public, anon, authenticated;
grant execute on function public.start_parallel_milestone(uuid, uuid) to service_role;

create or replace function public.assert_output_file_actor(p_output_document_id uuid, p_actor_id uuid, p_review boolean, p_require_active boolean)
returns void language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_d public.project_output_documents%rowtype;
  v_p public.projects%rowtype;
  v_m public.project_milestones%rowtype;
  v_user public.users%rowtype;
begin
  v_d := public.lock_output_file_document(p_output_document_id);
  select * into v_p from public.projects where id = v_d.project_id;
  select * into v_m from public.project_milestones where id = v_d.milestone_id;
  select * into v_user from public.users where id = p_actor_id and is_active is true for share;
  if not found or (p_review and v_user.role <> 'HEAD_SA') or (not p_review and v_m.pic_id is distinct from p_actor_id) then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if p_require_active and (v_p.status <> 'ACTIVE' or coalesce(v_p.is_postponed, false)
    or v_m.status <> 'IN_PROGRESS'
    or v_p.active_phase_id is distinct from v_d.phase_id
    or (not p_review and v_m.started_at is null and v_m.start_date is not null and v_m.start_date > (pg_catalog.now() at time zone 'Asia/Jakarta')::date)) then
    raise exception 'Output milestone is not active' using errcode = '22023';
  end if;
end $$;

revoke all on function public.assert_output_file_actor(uuid, uuid, boolean, boolean) from public, anon, authenticated, service_role;

create or replace function public.complete_phase_sa_milestone_phase30_core(
  p_milestone_id uuid, p_actor_id uuid, p_allow_empty boolean default false
)
returns table(changed boolean, project_id uuid)
language plpgsql set search_path = public, pg_catalog as $$
declare
  v_m public.project_milestones%rowtype;
  v_p public.projects%rowtype;
  v_stage public.workflow_stages%rowtype;
begin
  select p.* into v_p from public.projects p join public.project_milestones m on m.project_id = p.id where m.id = p_milestone_id for update of p;
  select * into v_m from public.project_milestones where id = p_milestone_id for update;
  if not found then raise exception 'Milestone not found'; end if;
  select * into v_p from public.projects where id = v_m.project_id;
  if v_p.active_phase_id is null then
    return query select * from public.complete_sa_output_milestone(p_milestone_id, p_actor_id, p_allow_empty);
    return;
  end if;
  if v_m.phase_id is distinct from v_p.active_phase_id then raise exception 'Milestone is not in the active phase'; end if;
  v_p.scenario_id := v_p.current_scenario_id;
  if not exists (select 1 from public.users where id = p_actor_id and is_active and
    (role = 'HEAD_SA' or role = 'SA' and id = v_m.pic_id)) then raise exception 'Forbidden'; end if;
  select * into v_stage from public.workflow_stages where id = v_m.workflow_stage_id;
  if v_stage.default_role is distinct from 'SA' or v_stage.scenario_id is distinct from v_p.scenario_id then
    raise exception 'Only SA output milestones use this completion gate';
  end if;
  if v_p.status <> 'ACTIVE' or v_p.is_postponed then raise exception 'Project is not active'; end if;
  if v_m.status = 'COMPLETED' then return query select false, v_m.project_id; return; end if;
  if v_m.status <> 'IN_PROGRESS' then raise exception 'Milestone is not in progress'; end if;
  if v_m.started_at is null and v_m.start_date is not null and v_m.start_date > (pg_catalog.now() at time zone 'Asia/Jakarta')::date then
    raise exception 'Milestone start date has not arrived';
  end if;
  perform 1 from public.project_output_documents where milestone_id = p_milestone_id for update;

  if exists (
    select 1 from public.project_output_documents od
    where od.milestone_id = p_milestone_id
      and (od.is_required or od.is_selected)
      and od.status <> 'APPROVED'
  ) or not exists (
    select 1 from public.project_output_documents od
    where od.milestone_id = p_milestone_id
      and (od.is_required or od.is_selected)
  ) then
    if not p_allow_empty or v_m.pic_id is distinct from p_actor_id then
      raise exception 'Selected output is missing or not approved';
    end if;
  end if;

  update public.project_milestones set status = 'COMPLETED', completed_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where id = p_milestone_id and status = 'IN_PROGRESS';
  return query select true, v_m.project_id;
end $$;

create or replace function public.complete_sa_output_milestone_phase30_core(
  p_milestone_id uuid, p_actor_id uuid, p_allow_empty boolean default false
)
returns table(changed boolean, project_id uuid)
language plpgsql security invoker set search_path = public as $$
declare
  v_m public.project_milestones%rowtype;
  v_p public.projects%rowtype;
  v_stage public.workflow_stages%rowtype;
  v_count integer;
begin
  select * into v_m from public.project_milestones where id = p_milestone_id for update;
  if not found then raise exception 'Milestone not found'; end if;
  select * into v_p from public.projects where id = v_m.project_id;
  select * into v_stage from public.workflow_stages where id = v_m.workflow_stage_id;
  if v_stage.default_role is distinct from 'SA' or v_stage.scenario_id is distinct from v_p.scenario_id then
    raise exception 'Only SA output milestones use this completion gate';
  end if;
  if v_p.status <> 'ACTIVE' or v_p.is_postponed then raise exception 'Project is not active'; end if;
  if v_m.status = 'COMPLETED' then return query select false, v_m.project_id; return; end if;
  if v_m.status <> 'IN_PROGRESS' then raise exception 'Milestone is not in progress'; end if;
  if v_m.started_at is null and v_m.start_date is not null and v_m.start_date > (pg_catalog.now() at time zone 'Asia/Jakarta')::date then
    raise exception 'Milestone start date has not arrived';
  end if;
  perform 1 from public.project_output_documents where milestone_id = p_milestone_id for update;
  select count(*) into v_count from public.project_output_documents od
  where od.milestone_id = p_milestone_id and (od.is_required or od.is_selected);
  if v_count = 0 then
    if not p_allow_empty or v_m.pic_id is distinct from p_actor_id then
      raise exception 'Only the PIC may complete a stage without output';
    end if;
  elsif exists (
    select 1 from public.project_output_documents od
    where od.milestone_id = p_milestone_id
      and (od.is_required or od.is_selected)
      and od.status <> 'APPROVED'
  ) then
    raise exception 'Selected outputs are not all approved';
  end if;
  update public.project_milestones set status = 'COMPLETED', completed_at = pg_catalog.now(), updated_at = pg_catalog.now()
  where id = p_milestone_id and status = 'IN_PROGRESS';
  return query select true, v_m.project_id;
end $$;

-- ============================================================================
-- 2. Catalog, Workflow Stages & Constraints for 1-to-1 Milestones
-- ============================================================================
alter table public.project_milestones
  drop constraint if exists project_milestones_project_id_workflow_stage_id_key;

alter table public.output_document_stage_catalog add column if not exists sort_order integer;

insert into public.output_document_stage_catalog(document_key, title, stage_key, group_key, is_required, sort_order) values
  -- Pra-Tender
  ('proposal_deck_solusi', 'Proposal / Solution Deck', 'PROPOSAL_SOLUTION', 'PRA_TENDER', true, 1),
  ('poc_demo', 'POC / Demo', 'DELIVERABLES', 'PRA_TENDER', false, 2),
  ('assessment', 'Assessment', 'ASSESSMENT_REPORT', 'PRA_TENDER', false, 3),
  ('kak_rfp', 'KAK / RFP', 'REQUIREMENT_GATHERING', 'PRA_TENDER', false, 4),
  ('rab', 'RAB', 'TECHNICAL_PROPOSAL_BOQ', 'PRA_TENDER', false, 5),
  ('kajian_teknis', 'Kajian Teknis', 'PAIN_POINT_ANALYSIS', 'PRA_TENDER', false, 6),
  ('spesifikasi_teknis', 'Spesifikasi Teknis', 'TECHNICAL_PROPOSAL_BOQ', 'PRA_TENDER', false, 7),
  ('analisa_kebutuhan', 'Analisa Kebutuhan', 'REQUIREMENT_GATHERING', 'PRA_TENDER', false, 8),
  ('operational_requirement', 'Operational Requirement', 'REQUIREMENT_GATHERING', 'PRA_TENDER', false, 9),
  ('rencana_distribusi', 'Rencana Distribusi', 'DELIVERABLES', 'PRA_TENDER', false, 10),
  -- On Submission Tender
  ('proposal_teknis', 'Proposal Teknis', 'TECHNICAL_PROPOSAL_BOQ', 'ON_SUBMISSION_TENDER', true, 1),
  ('metodologi_implementasi', 'Metodologi Implementasi', 'PROPOSAL_SOLUTION', 'ON_SUBMISSION_TENDER', false, 2),
  ('timeline_proyek', 'Timeline Proyek', 'TECHNICAL_PROPOSAL_BOQ', 'ON_SUBMISSION_TENDER', false, 3),
  ('identitas_barang_produk', 'Identitas Barang / Produk yang Ditawarkan', 'DELIVERABLES', 'ON_SUBMISSION_TENDER', false, 4),
  ('spesifikasi_teknis_toc', 'Spesifikasi Teknis / TOC', 'TECHNICAL_PROPOSAL_BOQ', 'ON_SUBMISSION_TENDER', false, 5),
  ('arsitektur_sistem', 'Arsitektur Sistem', 'PROPOSAL_SOLUTION', 'ON_SUBMISSION_TENDER', false, 6),
  ('poc_demo_report', 'POC / Demo Report', 'DELIVERABLES', 'ON_SUBMISSION_TENDER', false, 7)
on conflict (document_key) do update
  set title = excluded.title,
      stage_key = excluded.stage_key,
      group_key = excluded.group_key,
      is_required = excluded.is_required,
      sort_order = excluded.sort_order;

-- Ensure required SA & SALES workflow stages are active for Pra-Tender and On Submission Tender
update public.workflow_stages ws
set is_active = true
from public.scenarios s
where ws.scenario_id = s.id
  and s.name in ('Pra-Tender', 'On Submission Tender')
  and ws.stage_key in (
    'ASSESSMENT_REPORT',
    'REQUIREMENT_GATHERING',
    'PAIN_POINT_ANALYSIS',
    'PROPOSAL_SOLUTION',
    'DELIVERABLES',
    'TECHNICAL_PROPOSAL_BOQ',
    'TENDER_PROCESS'
  );

-- ============================================================================
-- 3. Update project_creation_operation to create 1 milestone per output document
-- ============================================================================
create or replace function public.project_creation_operation(
  p_actor_id uuid, p_request_id uuid, p_fingerprint text, p_operation text,
  p_payload jsonb default null, p_plan jsonb default null, p_lease uuid default null, p_ordinal integer default null
)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
#variable_conflict use_column
declare
  v_r public.project_creation_requests%rowtype;
  v_u public.users%rowtype;
  v_s public.scenarios%rowtype;
  v_f public.project_creation_files%rowtype;
  v_p public.projects%rowtype;
  v_item jsonb;
  v_id uuid;
  v_stages jsonb;
  v_keys text[];
  v_group text;
  v_count integer;
  v_stage record;
  v_milestone uuid;
  v_doc_key text;
  v_doc_title text;
  v_milestone_name text;
  v_milestone_desc text;
  v_doc_milestones jsonb := '{}'::jsonb;
begin
  select * into v_u from public.users where id = p_actor_id for share;
  if not found or v_u.role <> 'SALES' or v_u.is_active is not true or coalesce(v_u.must_change_password, false) then
    raise exception 'Creation actor is not eligible' using errcode = '42501';
  end if;
  if p_request_id is null or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$'
    or p_operation is null or p_operation not in ('LOOKUP', 'CLAIM', 'START_FILE', 'STORED_FILE', 'RELEASE', 'COMMIT') then
    raise exception 'Invalid creation operation' using errcode = '22023';
  end if;
  if p_operation in ('LOOKUP', 'CLAIM') and (p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or exists (select 1 from jsonb_object_keys(p_payload) k where k not in
      ('name', 'customer', 'scenario_id', 'estimated_revenue', 'selected_keys', 'attachments'))) then
    raise exception 'Invalid creation payload' using errcode = '22023';
  end if;
  select * into v_r from public.project_creation_requests where request_id = p_request_id for update;
  if not found then
    if p_operation = 'LOOKUP' then return jsonb_build_object('status', 'NONE'); end if;
    if p_operation <> 'CLAIM' or p_plan is null or jsonb_typeof(p_plan) <> 'object' then
      raise exception 'Creation reservation missing' using errcode = '55000';
    end if;
    if length(btrim(coalesce(p_payload->>'name', ''))) < 2 or length(btrim(coalesce(p_payload->>'customer', ''))) < 2
      or p_payload->>'estimated_revenue' is null or (p_payload->>'estimated_revenue')::numeric < 0
      or (p_payload->>'estimated_revenue')::numeric in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
      or jsonb_typeof(p_payload->'selected_keys') is distinct from 'array'
      or jsonb_typeof(p_payload->'attachments') is distinct from 'array'
      or jsonb_array_length(p_payload->'attachments') not between 2 and 21
      or (select count(*) from jsonb_array_elements(p_payload->'attachments') f where f->>'kind' = 'MOM') <> 1
      or (select count(*) from jsonb_array_elements(p_payload->'attachments') f where f->>'kind' = 'PHOTO') not between 1 and 10
      or (select count(*) from jsonb_array_elements(p_payload->'attachments') f where f->>'kind' = 'DOCUMENT') > 10 then
      raise exception 'Invalid creation manifest' using errcode = '22023';
    end if;
    insert into public.project_creation_requests(request_id, actor_id, fingerprint, payload, plan)
    values (p_request_id, p_actor_id, p_fingerprint, p_payload, p_plan) on conflict (request_id) do nothing;
    select * into v_r from public.project_creation_requests where request_id = p_request_id for update;
    if not exists (select 1 from public.project_creation_files where request_id = p_request_id) then
      for v_item in select value || jsonb_build_object('ordinal', ordinality - 1)
        from jsonb_array_elements(v_r.payload->'attachments') with ordinality
      loop
        if v_item->>'sha256' !~ '^[0-9a-f]{64}$' or nullif(btrim(v_item->>'name'), '') is null
          or nullif(btrim(v_item->>'mime'), '') is null or v_item->>'kind' not in ('MOM', 'PHOTO', 'DOCUMENT') then
          raise exception 'Invalid attachment manifest' using errcode = '22023';
        end if;
        v_id := gen_random_uuid();
        insert into public.project_creation_files(request_id, ordinal, id, kind, original_filename, mime_type, size_bytes, content_sha256, storage_path)
        values (p_request_id, (v_item->>'ordinal')::integer, v_id, v_item->>'kind', v_item->>'name', v_item->>'mime',
          (v_item->>'size')::bigint, v_item->>'sha256', 'project-intake/' || v_r.project_id::text || '/' || v_id::text || '/' || v_id::text || '-intake');
      end loop;
    end if;
  end if;
  if v_r.actor_id is distinct from p_actor_id then raise exception 'Creation actor mismatch' using errcode = '42501'; end if;
  if v_r.fingerprint is distinct from p_fingerprint
    or (p_payload is not null and v_r.payload is distinct from p_payload) then
    raise exception 'Creation payload conflicts' using errcode = '40001';
  end if;
  if v_r.status = 'COMMITTED' then
    select * into v_p from public.projects where id = v_r.project_id;
    if not found then raise exception 'Created project was deleted' using errcode = 'P0002'; end if;
    if v_p.sales_id is distinct from p_actor_id then raise exception 'Creation access no longer valid' using errcode = '42501'; end if;
    return jsonb_build_object('status', 'COMMITTED', 'project_id', v_r.project_id);
  end if;
  if p_operation = 'LOOKUP' then
    return jsonb_build_object('status', case when v_r.lease_until > clock_timestamp() then 'BUSY' else 'PROCESSING' end);
  end if;
  if p_operation = 'CLAIM' then
    if v_r.lease_until > clock_timestamp() then return jsonb_build_object('status', 'BUSY'); end if;
    update public.project_creation_requests set lease_token = gen_random_uuid(), lease_until = clock_timestamp() + interval '10 minutes', updated_at = now()
    where request_id = p_request_id returning * into v_r;
    return jsonb_build_object('status', 'PROCESSING', 'project_id', v_r.project_id, 'lease', v_r.lease_token, 'files',
      (select jsonb_agg(jsonb_build_object('ordinal', ordinal, 'state', state, 'storage_path', storage_path) order by ordinal)
       from public.project_creation_files where request_id = p_request_id));
  end if;
  if v_r.lease_token is distinct from p_lease or p_lease is null then
    raise exception 'Creation worker is fenced' using errcode = '55P03';
  end if;
  if p_operation = 'RELEASE' then
    update public.project_creation_requests set lease_token = null, lease_until = null, updated_at = now() where request_id = p_request_id;
    return jsonb_build_object('status', 'PROCESSING');
  end if;
  if v_r.lease_until <= clock_timestamp() then raise exception 'Creation lease expired' using errcode = '55P03'; end if;
  if p_operation in ('START_FILE', 'STORED_FILE') then
    select * into v_f from public.project_creation_files where request_id = p_request_id and ordinal = p_ordinal for update;
    if not found then raise exception 'Creation file missing' using errcode = '22023'; end if;
    if p_operation = 'START_FILE' and v_f.state <> 'PENDING' then raise exception 'Upload already started' using errcode = '55000'; end if;
    if p_operation = 'STORED_FILE' and v_f.state not in ('UPLOADING', 'STORED') then raise exception 'Upload not started' using errcode = '55000'; end if;
    update public.project_creation_files set state = case p_operation when 'START_FILE' then 'UPLOADING' else 'STORED' end, updated_at = now()
    where request_id = p_request_id and ordinal = p_ordinal;
    update public.project_creation_requests set lease_until = clock_timestamp() + interval '10 minutes', updated_at = now() where request_id = p_request_id;
    return jsonb_build_object('status', 'PROCESSING');
  end if;

  if exists (select 1 from public.project_creation_files where request_id = p_request_id and state <> 'STORED') then
    raise exception 'Intake is not confirmed' using errcode = '55000';
  end if;
  select * into v_s from public.scenarios where id = (v_r.payload->>'scenario_id')::uuid for share;
  if not found or v_s.is_active is not true or jsonb_build_object('id', v_s.id, 'name', v_s.name,
    'workflow_model', v_s.workflow_model, 'workflow_version', v_s.workflow_version) is distinct from v_r.plan->'scenario' then
    raise exception 'Creation scenario changed' using errcode = '55000';
  end if;
  perform 1 from public.workflow_stages where scenario_id = v_s.id and is_active order by id for share;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'description', description, 'step_order', step_order,
    'stage_key', stage_key, 'default_role', default_role) order by step_order), '[]'::jsonb) into v_stages
  from public.workflow_stages where scenario_id = v_s.id and is_active;
  if v_stages is distinct from v_r.plan->'stages' or jsonb_array_length(v_r.plan->'milestones') = 0 then
    raise exception 'Creation workflow changed' using errcode = '55000';
  end if;
  if v_s.workflow_model not in ('LEGACY', 'OPERATIONAL_V2')
    or (v_s.workflow_model = 'LEGACY' and v_s.workflow_version <> 1)
    or (v_s.workflow_model = 'OPERATIONAL_V2' and (v_s.workflow_version <> 2 or v_s.name not in ('Pra-Tender', 'On Submission Tender'))) then
    raise exception 'Unsupported creation workflow' using errcode = '55000';
  end if;
  v_group := case v_s.name when 'On Submission Tender' then 'ON_SUBMISSION_TENDER' else 'PRA_TENDER' end;
  perform 1 from public.output_document_stage_catalog order by document_key for share;
  select array_agg(k order by k) into v_keys from jsonb_array_elements_text(v_r.plan->'selected_keys') k;
  if v_keys is null or exists (select 1 from unnest(v_keys) k where not exists (select 1 from public.output_document_stage_catalog
      where document_key = k and group_key = v_group))
    or exists (select 1 from public.output_document_stage_catalog where group_key = v_group and is_required and not (document_key = any(v_keys)))
    or (select count(*) from unnest(v_keys)) <> (select count(distinct k) from unnest(v_keys) k)
    or jsonb_array_length(v_r.plan->'outputs') <> cardinality(v_keys)
    or exists (select 1 from jsonb_array_elements(v_r.plan->'outputs') o left join public.output_document_stage_catalog c on c.document_key = o->>'document_key'
      where c.document_key is null or not (c.document_key = any(v_keys)) or c.group_key <> v_group
        or c.stage_key is distinct from o->>'stage_key' or c.is_required is distinct from (o->>'is_required')::boolean) then
    raise exception 'Creation output mapping invalid' using errcode = '55000';
  end if;
  if exists (select 1 from jsonb_array_elements_text(v_r.payload->'selected_keys') k where not (k = any(v_keys)))
    or cardinality(v_keys) <> (select count(*) from public.output_document_stage_catalog where group_key = v_group
      and (is_required or v_r.payload->'selected_keys' ? document_key))
    or (select count(*) from jsonb_array_elements(v_r.plan->'outputs')) <>
      (select count(distinct o->>'document_key') from jsonb_array_elements(v_r.plan->'outputs') o) then
    raise exception 'Creation scope or stage coverage invalid' using errcode = '55000';
  end if;

  if v_s.workflow_model = 'LEGACY' then
    if (select count(*) from jsonb_array_elements(v_r.plan->'milestones')) <>
         (select count(distinct m->>'workflow_stage_id') from jsonb_array_elements(v_r.plan->'milestones') m)
      or jsonb_array_length(v_r.plan->'milestones') <> (select count(*) from public.workflow_stages ws where ws.scenario_id = v_s.id and ws.is_active)
      or (select jsonb_agg(m->>'workflow_stage_id' order by n) from jsonb_array_elements(v_r.plan->'milestones') with ordinality as entries(m, n))
        is distinct from (select jsonb_agg(ws.id::text order by ws.step_order) from public.workflow_stages ws where ws.scenario_id = v_s.id and ws.is_active) then
      raise exception 'Creation stage order or mapping changed' using errcode = '55000';
    end if;
  else
    -- OPERATIONAL_V2: 1 output document = 1 milestone ordered by canonical sort_order (+ trailing SALES stage for On Submission Tender)
    if exists (select 1 from public.workflow_stages ws where ws.scenario_id = v_s.id and ws.is_active
        and ws.default_role = 'SA' and exists (select 1 from public.output_document_stage_catalog c
          where c.document_key = any(v_keys) and c.stage_key = ws.stage_key)
        group by ws.stage_key having count(*) <> 1)
      or (select jsonb_agg(m->>'document_key' order by n) from jsonb_array_elements(v_r.plan->'milestones') with ordinality as entries(m, n)
          where nullif(btrim(m->>'document_key'), '') is not null)
        is distinct from (select jsonb_agg(c.document_key order by coalesce(c.sort_order, 999), ws.step_order, c.document_key)
          from public.output_document_stage_catalog c
          join public.workflow_stages ws on ws.scenario_id = v_s.id and ws.is_active and ws.default_role = 'SA' and ws.stage_key = c.stage_key
          where c.document_key = any(v_keys))
      or jsonb_array_length(v_r.plan->'milestones') <>
         (cardinality(v_keys) + (case when v_group = 'ON_SUBMISSION_TENDER' then 1 else 0 end))
      or (v_group = 'PRA_TENDER' and exists (select 1 from jsonb_array_elements(v_r.plan->'milestones') m
          join public.workflow_stages ws on ws.id = (m->>'workflow_stage_id')::uuid where ws.default_role = 'SALES'))
      or (v_group = 'ON_SUBMISSION_TENDER' and (
          select count(*) from jsonb_array_elements(v_r.plan->'milestones') with ordinality as entries(m, n)
          join public.workflow_stages ws on ws.id = (m->>'workflow_stage_id')::uuid
          where ws.scenario_id = v_s.id and ws.is_active and ws.default_role = 'SALES' and ws.stage_key = 'TENDER_PROCESS'
            and n = jsonb_array_length(v_r.plan->'milestones')
            and nullif(btrim(m->>'document_key'), '') is null
        ) <> 1) then
      raise exception 'Creation stage order or mapping changed' using errcode = '55000';
    end if;
  end if;

  insert into public.projects(id, name, customer, scenario_id, estimated_revenue, selected_document_keys, sales_id, status, is_postponed)
  values (v_r.project_id, v_r.payload->>'name', v_r.payload->>'customer', v_s.id, (v_r.payload->>'estimated_revenue')::numeric,
    to_jsonb(v_keys), p_actor_id, 'DRAFT', false);
  select * into v_p from public.projects where id = v_r.project_id;

  v_count := 0;
  for v_item in select value from jsonb_array_elements(v_r.plan->'milestones') loop
    v_count := v_count + 1;
    select * into v_stage from public.workflow_stages where id = (v_item->>'workflow_stage_id')::uuid and scenario_id = v_s.id and is_active;
    if not found or (v_item->>'step_order')::integer <> v_count
      or v_item->>'status' is distinct from (case when v_s.workflow_model = 'OPERATIONAL_V2' then 'CREATED'
        when v_count = 1 then 'COMPLETED' when v_count = 2 then 'IN_PROGRESS' else 'CREATED' end) then
      raise exception 'Creation milestone mapping invalid' using errcode = '55000';
    end if;

    v_doc_key := nullif(btrim(v_item->>'document_key'), '');
    if v_s.workflow_model = 'OPERATIONAL_V2' then
      if v_stage.default_role = 'SA' then
        select c.title into v_doc_title from public.output_document_stage_catalog c
        where c.document_key = v_doc_key and c.group_key = v_group and c.stage_key = v_stage.stage_key and c.document_key = any(v_keys);
        if not found then raise exception 'Creation milestone mapping invalid' using errcode = '55000'; end if;
        v_milestone_name := v_doc_title;
        v_milestone_desc := 'Solution Architect menyiapkan ' || lower(v_doc_title) || '.';
      elsif v_group = 'ON_SUBMISSION_TENDER' and v_stage.default_role = 'SALES' and v_doc_key is null then
        v_milestone_name := v_stage.name;
        v_milestone_desc := v_stage.description;
      else
        raise exception 'Creation milestone mapping invalid' using errcode = '55000';
      end if;
    else
      v_milestone_name := v_stage.name;
      v_milestone_desc := v_stage.description;
    end if;

    insert into public.project_milestones(project_id, workflow_stage_id, name, description, step_order, status, completed_at)
    values (v_p.id, v_stage.id, v_milestone_name, v_milestone_desc, v_count, v_item->>'status',
      case when v_item->>'status' = 'COMPLETED' then now() end)
    returning id into v_milestone;

    if v_doc_key is not null then
      v_doc_milestones := jsonb_set(v_doc_milestones, array[v_doc_key], to_jsonb(v_milestone::text));
    end if;
  end loop;

  for v_item in select value from jsonb_array_elements(v_r.plan->'outputs') loop
    v_doc_key := v_item->>'document_key';
    if v_s.workflow_model = 'OPERATIONAL_V2' then
      v_milestone := nullif(v_doc_milestones->>v_doc_key, '')::uuid;
    else
      select pm.id into v_milestone from public.project_milestones pm join public.workflow_stages ws on ws.id = pm.workflow_stage_id
      where pm.project_id = v_p.id and ws.stage_key = v_item->>'stage_key' and ws.default_role = 'SA' limit 1;
    end if;
    if v_milestone is null then raise exception 'Output milestone missing' using errcode = '55000'; end if;
    insert into public.project_output_documents(project_id, document_key, milestone_id, title, is_required, is_selected, status)
    values (v_p.id, v_doc_key, v_milestone, v_item->>'title', (v_item->>'is_required')::boolean, true, 'TO_DO');
  end loop;

  insert into public.project_intake_attachments(id, project_id, kind, original_filename, storage_path, mime_type, size_bytes, created_by)
  select id, v_p.id, kind, original_filename, storage_path, mime_type, size_bytes, p_actor_id from public.project_creation_files where request_id = p_request_id;
  update public.project_creation_requests set status = 'COMMITTED', committed_at = now(), updated_at = now(), lease_token = null, lease_until = null
  where request_id = p_request_id;
  return jsonb_build_object('status', 'COMMITTED', 'project_id', v_p.id);
end $$;

revoke all on function public.project_creation_operation(uuid, uuid, text, text, jsonb, jsonb, uuid, integer) from public, anon, authenticated;
grant execute on function public.project_creation_operation(uuid, uuid, text, text, jsonb, jsonb, uuid, integer) to service_role;

-- ============================================================================
-- 4. Update sync_phase_output_scope_phase30_core & sync_draft_output_scope_phase30_core
--    so splitting shared pre-existing milestones always yields strict 1-to-1
-- ============================================================================
create or replace function public.sync_phase_output_scope_phase30_core(
  p_project_id uuid, p_sales_id uuid, p_selected_keys text[]
)
returns table(selected_keys text[], milestone_count integer)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_project public.projects%rowtype;
  v_scenario_name text;
  v_final text[];
  v_stage record;
  v_output record;
  v_milestone record;
  v_legacy_exists boolean;
  v_used_milestones uuid[] := array[]::uuid[];
  v_max_prev integer := 0;
begin
  select * into v_project from public.projects where id = p_project_id for update;
  if v_project.active_phase_id is null then raise exception 'Legacy phase classification requires manual review.'; end if;
  if not exists (select 1 from public.project_phases ph where ph.id = v_project.active_phase_id and ph.project_id = p_project_id
    and ph.scenario_id = v_project.current_scenario_id and ph.status = 'DRAFT') then raise exception 'Invalid active phase'; end if;
  v_project.scenario_id := v_project.current_scenario_id;
  if not found or v_project.sales_id is distinct from p_sales_id
    or v_project.status <> 'DRAFT' or coalesce(v_project.is_postponed, false)
    or not exists (select 1 from public.users where id = p_sales_id and role = 'SALES' and is_active is true) then
    raise exception 'Only the Sales owner may change an unlocked DRAFT scope';
  end if;
  if exists (select 1 from public.project_plan_approvals
    where project_id = p_project_id and phase_id = v_project.active_phase_id and status in ('PENDING', 'APPROVED')) then
    raise exception 'Project plan is pending review or locked';
  end if;
  select name into v_scenario_name from public.scenarios where id = v_project.scenario_id;
  if v_scenario_name not in ('Pra-Tender', 'On Submission Tender') or v_scenario_name is null then
    raise exception 'Unsupported project scenario';
  end if;
  if p_selected_keys is null or exists (
    select 1 from pg_catalog.unnest(p_selected_keys) k
    where k is null or pg_catalog.btrim(k) = '' or not exists (
      select 1 from public.output_document_stage_catalog c where c.document_key = k
        and c.group_key = case v_scenario_name when 'Pra-Tender' then 'PRA_TENDER' else 'ON_SUBMISSION_TENDER' end
    )
  ) then raise exception 'Invalid output selection for scenario'; end if;

  select pg_catalog.array_agg(document_key order by coalesce(sort_order, 999), document_key) into v_final
  from public.output_document_stage_catalog c
  where c.group_key = case v_scenario_name when 'Pra-Tender' then 'PRA_TENDER' else 'ON_SUBMISSION_TENDER' end
    and (c.is_required or c.document_key = any(p_selected_keys));

  if exists (select 1 from public.project_milestones where project_id = p_project_id and phase_id = v_project.active_phase_id and status <> 'CREATED') then
    raise exception 'DRAFT milestone already contains workflow progress';
  end if;
  if exists (
    select 1 from public.project_output_documents od
    where od.project_id = p_project_id and od.phase_id = v_project.active_phase_id and not (od.document_key = any(v_final))
      and (od.status not in ('TO_DO', 'NOT_REQUIRED') or od.file_name is not null
        or od.storage_path is not null or od.current_version_id is not null
        or od.uploaded_at is not null or od.reviewed_at is not null
        or exists (select 1 from public.project_output_document_versions ov where ov.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_files f where f.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_draft_requests r where r.output_document_id = od.id))
  ) then raise exception 'An output to be removed has work or version history'; end if;
  if exists (
    select 1 from public.project_output_documents od
    join public.output_document_stage_catalog c on c.document_key = od.document_key
    left join public.project_milestones pm on pm.id = od.milestone_id
    left join public.workflow_stages ws on ws.id = pm.workflow_stage_id
    where od.project_id = p_project_id and od.phase_id = v_project.active_phase_id and od.document_key = any(v_final)
      and (od.status not in ('TO_DO', 'NOT_REQUIRED') or od.file_name is not null
        or od.storage_path is not null or od.current_version_id is not null
        or exists (select 1 from public.project_output_document_versions ov where ov.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_files f where f.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_draft_requests r where r.output_document_id = od.id))
      and (pm.id is null or pm.project_id is distinct from p_project_id
        or ws.stage_key is distinct from c.stage_key or ws.default_role is distinct from 'SA'
        or ws.scenario_id is distinct from v_project.scenario_id)
  ) then raise exception 'An output with work has an invalid milestone mapping'; end if;

  for v_milestone in
    select pm.id from public.project_milestones pm
    join public.workflow_stages ws on ws.id = pm.workflow_stage_id
    where pm.project_id = p_project_id and pm.phase_id = v_project.active_phase_id and ws.default_role = 'SA'
      and not exists (
        select 1 from public.project_output_documents od
        where od.milestone_id = pm.id and od.document_key = any(v_final)
      )
  loop
    if exists (select 1 from public.documents where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_contributions where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_deadline_history where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_deadline_approvals where milestone_id = v_milestone.id)
      or exists (select 1 from public.notifications where milestone_id = v_milestone.id) then
      raise exception 'An empty milestone has linked work or history';
    end if;
    if pg_catalog.to_regclass('public.milestone_submission_packages') is not null then
      execute 'select exists(select 1 from public.milestone_submission_packages where milestone_id = $1)'
        into v_legacy_exists using v_milestone.id;
      if v_legacy_exists then raise exception 'An empty milestone has legacy submissions'; end if;
    end if;
    if pg_catalog.to_regclass('public.milestone_approvals') is not null then
      execute 'select exists(select 1 from public.milestone_approvals where milestone_id = $1)'
        into v_legacy_exists using v_milestone.id;
      if v_legacy_exists then raise exception 'An empty milestone has legacy approvals'; end if;
    end if;
  end loop;

  delete from public.project_output_documents od
  where od.project_id = p_project_id and od.phase_id = v_project.active_phase_id and not (od.document_key = any(v_final));

  delete from public.project_milestones pm
  using public.workflow_stages ws
  where pm.project_id = p_project_id and pm.phase_id = v_project.active_phase_id and ws.id = pm.workflow_stage_id and ws.default_role = 'SA'
    and not exists (select 1 from public.project_output_documents od where od.milestone_id = pm.id and od.document_key = any(v_final));

  if exists (
    select 1 from public.output_document_stage_catalog c
    where c.document_key = any(v_final) and not exists (
      select 1 from public.workflow_stages ws where ws.scenario_id = v_project.scenario_id
        and ws.stage_key = c.stage_key and ws.default_role = 'SA' and ws.is_active is true)
  ) then raise exception 'Selected output has no active SA stage'; end if;
  if v_scenario_name = 'On Submission Tender' and (select count(*) from public.workflow_stages
      where scenario_id = v_project.scenario_id and default_role = 'SALES' and stage_key = 'TENDER_PROCESS' and is_active is true) <> 1 then
    raise exception 'Final Sales stage is missing';
  end if;

  for v_output in
    select c.document_key, c.title, c.stage_key, c.is_required, coalesce(c.sort_order, 999) as sort_order,
           ws.id as stage_id, ws.name as stage_name, ws.description as stage_description, ws.step_order as stage_order
    from public.output_document_stage_catalog c
    join public.workflow_stages ws on ws.stage_key = c.stage_key and ws.scenario_id = v_project.scenario_id
      and ws.default_role = 'SA' and ws.is_active is true
    where c.document_key = any(v_final)
    order by coalesce(c.sort_order, 999), ws.step_order, c.document_key
  loop
    select pm.id, pm.start_date, pm.duration_working_days, pm.due_date into v_milestone
    from public.project_output_documents od
    join public.project_milestones pm on pm.id = od.milestone_id
    where od.project_id = p_project_id and od.phase_id = v_project.active_phase_id and od.document_key = v_output.document_key;

    if v_milestone.id is null or (v_milestone.id = any(v_used_milestones)) then
      insert into public.project_milestones(
        project_id, phase_id, workflow_stage_id, name, description,
        start_date, duration_working_days, due_date, step_order, status
      )
      values (
        p_project_id, v_project.active_phase_id, v_output.stage_id, v_output.title,
        'Solution Architect menyiapkan ' || lower(v_output.title) || '.',
        v_milestone.start_date, v_milestone.duration_working_days, v_milestone.due_date, 1, 'CREATED'
      )
      returning id into v_milestone;

      insert into public.project_output_documents(project_id, phase_id, document_key, milestone_id, title, is_required, is_selected, status)
      values (p_project_id, v_project.active_phase_id, v_output.document_key, v_milestone.id, v_output.title, v_output.is_required, true, 'TO_DO')
      on conflict (project_id, document_key) do update
        set milestone_id = excluded.milestone_id, phase_id = excluded.phase_id, is_required = excluded.is_required,
          is_selected = true,
          status = case when public.project_output_documents.status = 'NOT_REQUIRED' then 'TO_DO'
            else public.project_output_documents.status end,
          updated_at = pg_catalog.now();
    else
      update public.project_milestones
      set name = v_output.title,
          description = 'Solution Architect menyiapkan ' || lower(v_output.title) || '.',
          workflow_stage_id = v_output.stage_id,
          updated_at = pg_catalog.now()
      where id = v_milestone.id;

      update public.project_output_documents
      set is_required = v_output.is_required, is_selected = true, title = v_output.title,
        status = case when status = 'NOT_REQUIRED' then 'TO_DO' else status end,
        updated_at = pg_catalog.now()
      where project_id = p_project_id and document_key = v_output.document_key;
    end if;
    v_used_milestones := pg_catalog.array_append(v_used_milestones, v_milestone.id);
  end loop;

  if v_scenario_name = 'On Submission Tender' then
    select ws.id, ws.name, ws.description into v_stage
    from public.workflow_stages ws
    where ws.scenario_id = v_project.scenario_id and ws.default_role = 'SALES' and ws.stage_key = 'TENDER_PROCESS' and ws.is_active is true
    limit 1;

    if not exists (
      select 1 from public.project_milestones pm
      where pm.project_id = p_project_id and pm.phase_id = v_project.active_phase_id and pm.workflow_stage_id = v_stage.id
    ) then
      insert into public.project_milestones(project_id, phase_id, workflow_stage_id, name, description, step_order, status)
      values (p_project_id, v_project.active_phase_id, v_stage.id, v_stage.name, v_stage.description, 999, 'CREATED');
    end if;
  end if;

  select coalesce(max(step_order), 0) into v_max_prev
  from public.project_milestones
  where project_id = p_project_id and phase_id is distinct from v_project.active_phase_id;

  update public.project_milestones pm
  set step_order = ranked.position + v_max_prev,
      updated_at = pg_catalog.now()
  from (
    select pm2.id,
      pg_catalog.row_number() over (
        order by
          case when ws.default_role = 'SA' then 0 else 1 end,
          coalesce(c.sort_order, 999),
          ws.step_order,
          coalesce(c.document_key, '')
      )::integer as position
    from public.project_milestones pm2
    join public.workflow_stages ws on ws.id = pm2.workflow_stage_id
    left join public.project_output_documents od on od.milestone_id = pm2.id and od.project_id = pm2.project_id
    left join public.output_document_stage_catalog c on c.document_key = od.document_key
    where pm2.project_id = p_project_id and pm2.phase_id = v_project.active_phase_id
  ) ranked
  where pm.id = ranked.id and pm.step_order is distinct from (ranked.position + v_max_prev);

  update public.projects set selected_document_keys = pg_catalog.to_jsonb(v_final), updated_at = pg_catalog.now()
  where id = p_project_id;
  update public.project_phases set selected_document_keys = pg_catalog.to_jsonb(v_final)
  where id = v_project.active_phase_id;

  return query select v_final, (select count(*)::integer from public.project_milestones where project_id = p_project_id and phase_id = v_project.active_phase_id);
end;
$$;

create or replace function public.sync_draft_output_scope_phase30_core(
  p_project_id uuid, p_sales_id uuid, p_selected_keys text[]
)
returns table(selected_keys text[], milestone_count integer)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_project public.projects%rowtype;
  v_final text[];
  v_stage record;
  v_output record;
  v_milestone record;
  v_used_milestones uuid[] := array[]::uuid[];
begin
  select * into v_project from public.projects where id = p_project_id for update;
  if not found or v_project.sales_id is distinct from p_sales_id
    or v_project.status <> 'DRAFT' or coalesce(v_project.is_postponed, false)
    or not exists (select 1 from public.users where id = p_sales_id and role = 'SALES' and is_active is true) then
    raise exception 'Only the Sales owner may change an unlocked DRAFT scope';
  end if;
  if v_project.active_phase_id is not null then
    raise exception 'Project uses sequential phases. Use sync_phase_output_scope.';
  end if;
  if exists (select 1 from public.project_plan_approvals where project_id = p_project_id and status in ('PENDING', 'APPROVED')) then
    raise exception 'Project plan is pending review or locked';
  end if;
  if p_selected_keys is null or exists (
    select 1 from pg_catalog.unnest(p_selected_keys) k
    where k is null or pg_catalog.btrim(k) = '' or not exists (
      select 1 from public.output_document_stage_catalog c where c.document_key = k
    )
  ) then raise exception 'Invalid output selection'; end if;

  select pg_catalog.array_agg(document_key order by coalesce(sort_order, 999), document_key) into v_final
  from public.output_document_stage_catalog c
  where (c.is_required or c.document_key = any(p_selected_keys));

  if exists (select 1 from public.project_milestones where project_id = p_project_id and status <> 'CREATED') then
    raise exception 'DRAFT milestone already contains workflow progress';
  end if;
  if exists (
    select 1 from public.project_output_documents od
    where od.project_id = p_project_id and not (od.document_key = any(v_final))
      and (od.status not in ('TO_DO', 'NOT_REQUIRED') or od.file_name is not null
        or od.storage_path is not null or od.current_version_id is not null
        or od.uploaded_at is not null or od.reviewed_at is not null
        or exists (select 1 from public.project_output_document_versions ov where ov.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_files f where f.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_draft_requests r where r.output_document_id = od.id))
  ) then raise exception 'An output to be removed has work or version history'; end if;
  if exists (
    select 1 from public.project_output_documents od
    join public.output_document_stage_catalog c on c.document_key = od.document_key
    left join public.project_milestones pm on pm.id = od.milestone_id
    left join public.workflow_stages ws on ws.id = pm.workflow_stage_id
    where od.project_id = p_project_id and od.document_key = any(v_final)
      and (od.status not in ('TO_DO', 'NOT_REQUIRED') or od.file_name is not null
        or od.storage_path is not null or od.current_version_id is not null
        or exists (select 1 from public.project_output_document_versions ov where ov.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_files f where f.output_document_id = od.id)
        or exists (select 1 from public.project_output_document_draft_requests r where r.output_document_id = od.id))
      and (pm.id is null or pm.project_id is distinct from p_project_id
        or ws.stage_key is distinct from c.stage_key or ws.default_role is distinct from 'SA'
        or ws.scenario_id is distinct from v_project.scenario_id)
  ) then raise exception 'An output with work has an invalid milestone mapping'; end if;

  for v_milestone in
    select pm.id from public.project_milestones pm
    join public.workflow_stages ws on ws.id = pm.workflow_stage_id
    where pm.project_id = p_project_id and ws.default_role = 'SA'
      and not exists (
        select 1 from public.project_output_documents od
        where od.milestone_id = pm.id and od.document_key = any(v_final)
      )
  loop
    if exists (select 1 from public.documents where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_contributions where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_deadline_history where milestone_id = v_milestone.id)
      or exists (select 1 from public.milestone_deadline_approvals where milestone_id = v_milestone.id)
      or exists (select 1 from public.notifications where milestone_id = v_milestone.id) then
      raise exception 'An empty milestone has linked work or history';
    end if;
  end loop;

  delete from public.project_output_documents od
  where od.project_id = p_project_id and not (od.document_key = any(v_final));
  delete from public.project_milestones pm using public.workflow_stages ws
  where pm.project_id = p_project_id and ws.id = pm.workflow_stage_id and ws.default_role = 'SA'
    and not exists (select 1 from public.project_output_documents od where od.milestone_id = pm.id and od.document_key = any(v_final));

  if exists (
    select 1 from public.output_document_stage_catalog c
    where c.document_key = any(v_final) and not exists (
      select 1 from public.workflow_stages ws where ws.scenario_id = v_project.scenario_id
        and ws.stage_key = c.stage_key and ws.default_role = 'SA' and ws.is_active is true)
  ) then raise exception 'Selected output has no active SA stage'; end if;
  if (select count(*) from public.workflow_stages
      where scenario_id = v_project.scenario_id and default_role = 'SALES' and stage_key = 'TENDER_PROCESS' and is_active is true) <> 1 then
    raise exception 'Final Sales stage is missing';
  end if;

  for v_output in
    select c.document_key, c.title, c.stage_key, c.is_required, coalesce(c.sort_order, 999) as sort_order,
           ws.id as stage_id, ws.name as stage_name, ws.description as stage_description, ws.step_order as stage_order
    from public.output_document_stage_catalog c
    join public.workflow_stages ws on ws.stage_key = c.stage_key and ws.scenario_id = v_project.scenario_id
      and ws.default_role = 'SA' and ws.is_active is true
    where c.document_key = any(v_final)
    order by coalesce(c.sort_order, 999), ws.step_order, c.document_key
  loop
    select pm.id, pm.start_date, pm.duration_working_days, pm.due_date into v_milestone
    from public.project_output_documents od
    join public.project_milestones pm on pm.id = od.milestone_id
    where od.project_id = p_project_id and od.document_key = v_output.document_key;

    if v_milestone.id is null or (v_milestone.id = any(v_used_milestones)) then
      insert into public.project_milestones(
        project_id, workflow_stage_id, name, description,
        start_date, duration_working_days, due_date, step_order, status
      )
      values (
        p_project_id, v_output.stage_id, v_output.title,
        'Solution Architect menyiapkan ' || lower(v_output.title) || '.',
        v_milestone.start_date, v_milestone.duration_working_days, v_milestone.due_date, 1, 'CREATED'
      )
      returning id into v_milestone;

      insert into public.project_output_documents(project_id, document_key, milestone_id, title, is_required, is_selected, status)
      values (p_project_id, v_output.document_key, v_milestone.id, v_output.title, v_output.is_required, true, 'TO_DO')
      on conflict (project_id, document_key) do update
        set milestone_id = excluded.milestone_id, is_required = excluded.is_required,
          is_selected = true,
          status = case when public.project_output_documents.status = 'NOT_REQUIRED' then 'TO_DO'
            else public.project_output_documents.status end,
          updated_at = pg_catalog.now();
    else
      update public.project_milestones
      set name = v_output.title,
          description = 'Solution Architect menyiapkan ' || lower(v_output.title) || '.',
          workflow_stage_id = v_output.stage_id,
          updated_at = pg_catalog.now()
      where id = v_milestone.id;

      update public.project_output_documents
      set is_required = v_output.is_required, is_selected = true, title = v_output.title,
        status = case when status = 'NOT_REQUIRED' then 'TO_DO' else status end,
        updated_at = pg_catalog.now()
      where project_id = p_project_id and document_key = v_output.document_key;
    end if;
    v_used_milestones := pg_catalog.array_append(v_used_milestones, v_milestone.id);
  end loop;

  select ws.id, ws.name, ws.description into v_stage
  from public.workflow_stages ws
  where ws.scenario_id = v_project.scenario_id and ws.default_role = 'SALES' and ws.stage_key = 'TENDER_PROCESS' and ws.is_active is true
  limit 1;

  if not exists (
    select 1 from public.project_milestones pm
    where pm.project_id = p_project_id and pm.workflow_stage_id = v_stage.id
  ) then
    insert into public.project_milestones(project_id, workflow_stage_id, name, description, step_order, status)
    values (p_project_id, v_stage.id, v_stage.name, v_stage.description, 999, 'CREATED');
  end if;

  update public.project_milestones pm set step_order = ranked.position, updated_at = pg_catalog.now()
  from (
    select pm2.id,
      pg_catalog.row_number() over (
        order by
          case when ws.default_role = 'SA' then 0 else 1 end,
          coalesce(c.sort_order, 999),
          ws.step_order,
          coalesce(c.document_key, '')
      )::integer as position
    from public.project_milestones pm2
    join public.workflow_stages ws on ws.id = pm2.workflow_stage_id
    left join public.project_output_documents od on od.milestone_id = pm2.id and od.project_id = pm2.project_id
    left join public.output_document_stage_catalog c on c.document_key = od.document_key
    where pm2.project_id = p_project_id
  ) ranked
  where pm.id = ranked.id and pm.step_order is distinct from ranked.position;

  update public.projects set selected_document_keys = pg_catalog.to_jsonb(v_final), updated_at = pg_catalog.now()
  where id = p_project_id;
  return query select v_final, (select count(*)::integer from public.project_milestones where project_id = p_project_id);
end;
$$;

-- ============================================================================
-- 5. Update mutate_approved_project_scope so canonical sort_order & SALES-last hold
-- ============================================================================
create or replace function public.mutate_approved_project_scope(
  p_project_id uuid, p_actor_id uuid, p_action text,
  p_payload jsonb, p_request_id uuid, p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  p public.projects%rowtype;
  actor public.users%rowtype;
  r public.project_scope_changes%rowtype;
  keys text[];
  original text[];
  group_name text;
  d record;
  m public.project_milestones%rowtype;
  item jsonb;
  start_day date;
  duration integer;
  due_day date;
  v_max_prev integer := 0;
begin
  select * into p from public.projects where id = p_project_id for update;
  select * into actor from public.users where id = p_actor_id and is_active;
  if p.id is null or actor.id is null then raise exception 'Forbidden' using errcode = '42501'; end if;
  if p_request_id is null or p_action not in ('REQUEST', 'APPROVED', 'REJECTED', 'CANCELLED') or p_action is null then
    raise exception 'Invalid request' using errcode = '22023';
  end if;
  if p_action = 'REQUEST' then
    if actor.role <> 'SALES' or p.sales_id is distinct from actor.id then raise exception 'Forbidden' using errcode = '42501'; end if;
    select * into r from public.project_scope_changes where id = p_request_id;
    if found then
      if r.project_id <> p.id or r.requested_by <> actor.id or r.proposal <> p_payload then raise exception 'Request ID reused' using errcode = '40001'; end if;
      return to_jsonb(r);
    end if;
    if p.status <> 'ACTIVE' or coalesce(p.is_postponed, false) or p.active_phase_id is null or p.pic_id is null
      or not exists (select 1 from public.project_phases ph where ph.id = p.active_phase_id and ph.status = 'ACTIVE')
      or not exists (select 1 from public.project_plan_approvals a where a.project_id = p.id and a.phase_id = p.active_phase_id and a.status = 'APPROVED') then
      raise exception 'Approved active plan required' using errcode = '55000';
    end if;
    if p_expected_updated_at is null or p.updated_at <> p_expected_updated_at then raise exception 'Project changed' using errcode = '40001'; end if;
    if exists (select 1 from public.project_scope_changes where project_id = p.id and status = 'PENDING') then raise exception 'Request already pending' using errcode = '55000'; end if;
    if nullif(btrim(p_payload->>'reason'), '') is null or length(p_payload->>'reason') > 2000
      or jsonb_typeof(p_payload->'selected_keys') is distinct from 'array'
      or jsonb_typeof(p_payload->'additions') is distinct from 'array' then
      raise exception 'Invalid proposal' using errcode = '22023';
    end if;
    select array_agg(value order by value) into keys from jsonb_array_elements_text(p_payload->'selected_keys');
    keys := coalesce(keys, array[]::text[]);
    if cardinality(keys) <> (select count(distinct k) from unnest(keys) k) then raise exception 'Duplicate keys' using errcode = '22023'; end if;
    select phase_key into group_name from public.project_phases where id = p.active_phase_id;
    if exists (select 1 from unnest(keys) k where not exists (select 1 from public.output_document_stage_catalog c where c.document_key = k and c.group_key = group_name))
      or exists (select 1 from public.output_document_stage_catalog c where c.group_key = group_name and c.is_required and not (c.document_key = any(keys))) then
      raise exception 'Invalid scope or missing mandatory output' using errcode = '22023';
    end if;
    select coalesce(array_agg(document_key order by document_key), array[]::text[]) into original
    from public.project_output_documents where project_id = p.id and phase_id = p.active_phase_id and (is_required or is_selected);
    if keys = original then raise exception 'Scope is unchanged' using errcode = '22023'; end if;
    for d in select od.* from public.project_output_documents od where od.project_id = p.id and od.phase_id = p.active_phase_id
      and (od.is_required or od.is_selected) and not (od.document_key = any(keys)) loop
      select * into m from public.project_milestones where id = d.milestone_id;
      if (m.id is not null and m.status <> 'CREATED') or d.status not in ('TO_DO', 'NOT_REQUIRED') or d.file_name is not null or d.storage_path is not null
        or d.current_version_id is not null or d.uploaded_at is not null or d.reviewed_at is not null or d.draft_revision <> 0 then
        raise exception 'Started output cannot be removed' using errcode = '55000';
      end if;
      perform public.assert_scope_unreferenced('public.project_output_documents'::regclass, d.id);
    end loop;
    if jsonb_array_length(p_payload->'additions') <> (select count(*) from unnest(keys) k where not (k = any(original)))
      or exists (select 1 from jsonb_array_elements(p_payload->'additions') a where not (a->>'key' = any(keys)) or a->>'key' = any(original)) then
      raise exception 'Invalid additions' using errcode = '22023';
    end if;
    insert into public.project_scope_changes(id, project_id, phase_id, requested_by, reason, before_keys, proposal, before_state)
    values (p_request_id, p.id, p.active_phase_id, actor.id, btrim(p_payload->>'reason'), original, p_payload, public.scope_change_state(p.id, p.active_phase_id))
    returning * into r;
    insert into public.activity_logs(project_id, user_id, action, description) values (p.id, actor.id, 'PROJECT_SCOPE_REQUESTED', 'Project plan change requested: ' || r.reason);
    perform public.notify_scope_change(r.id, 'REQUESTED');
    return to_jsonb(r);
  end if;
  select * into r from public.project_scope_changes where id = (p_payload->>'change_id')::uuid and project_id = p.id for update;
  if r.id is null then raise exception 'Request not found' using errcode = '22023'; end if;
  if (p_action = 'CANCELLED' and (actor.role <> 'SALES' or actor.id <> p.sales_id or actor.id <> r.requested_by))
    or (p_action <> 'CANCELLED' and actor.role <> 'HEAD_SA') then raise exception 'Forbidden' using errcode = '42501'; end if;
  if r.status <> 'PENDING' then
    if r.review_request_id = p_request_id and r.status = p_action and r.reviewed_by = actor.id
      and r.review_note is not distinct from nullif(btrim(p_payload->>'note'), '') then return to_jsonb(r); end if;
    raise exception 'Request already reviewed' using errcode = '40001';
  end if;
  if p_action = 'REJECTED' and nullif(btrim(p_payload->>'note'), '') is null then raise exception 'Review note required' using errcode = '22023'; end if;
  if p_action = 'APPROVED' then
    if p.status <> 'ACTIVE' or coalesce(p.is_postponed, false) or p.active_phase_id is distinct from r.phase_id or p.pic_id is null
      or not exists (select 1 from public.project_phases ph where ph.id = r.phase_id and ph.status = 'ACTIVE') then
      raise exception 'Project no longer editable' using errcode = '55000';
    end if;
    select coalesce(array_agg(document_key order by document_key), array[]::text[]) into original from public.project_output_documents
    where project_id = p.id and phase_id = r.phase_id and (is_required or is_selected);
    if original <> r.before_keys then raise exception 'Scope changed' using errcode = '40001'; end if;
    select array_agg(value order by value) into keys from jsonb_array_elements_text(r.proposal->'selected_keys');
    keys := coalesce(keys, array[]::text[]);
    select phase_key into group_name from public.project_phases where id = r.phase_id;
    if exists (select 1 from public.output_document_stage_catalog c where c.group_key = group_name and c.is_required and not (c.document_key = any(keys))) then
      raise exception 'Mandatory output cannot be removed' using errcode = '55000';
    end if;
    perform 1 from public.project_milestones where project_id = p.id and phase_id = r.phase_id order by id for update;
    perform 1 from public.project_output_documents where project_id = p.id and phase_id = r.phase_id order by id for update;
    for d in select od.* from public.project_output_documents od where od.project_id = p.id and od.phase_id = r.phase_id
      and (od.is_required or od.is_selected) and not (od.document_key = any(keys)) loop
      select * into m from public.project_milestones where id = d.milestone_id;
      if (m.id is not null and m.status <> 'CREATED') or d.status not in ('TO_DO', 'NOT_REQUIRED') or d.file_name is not null or d.storage_path is not null
        or d.current_version_id is not null or d.uploaded_at is not null or d.reviewed_at is not null or d.draft_revision <> 0 then
        raise exception 'Started output cannot be removed' using errcode = '55000';
      end if;
      perform public.assert_scope_unreferenced('public.project_output_documents'::regclass, d.id);
      delete from public.project_output_documents where id = d.id;
      if d.milestone_id is not null and not exists (select 1 from public.project_output_documents where milestone_id = d.milestone_id) then
        perform public.assert_scope_unreferenced('public.project_milestones'::regclass, d.milestone_id);
        delete from public.project_milestones where id = d.milestone_id;
      end if;
    end loop;
    for d in select c.*, ws.id stage_id, ws.name stage_name, ws.description stage_description, ws.step_order stage_order
      from public.output_document_stage_catalog c join public.workflow_stages ws on ws.stage_key = c.stage_key
        and ws.scenario_id = p.current_scenario_id and ws.default_role = 'SA' and ws.is_active
      where c.group_key = group_name and c.document_key = any(keys) and not (c.document_key = any(original))
      order by coalesce(c.sort_order, 999), c.document_key loop
      select value into item from jsonb_array_elements(r.proposal->'additions') where value->>'key' = d.document_key;
      if item is null then raise exception 'New output schedule required' using errcode = '22023'; end if;
      start_day := (item->>'start_date')::date; duration := (item->>'duration_working_days')::integer; due_day := (item->>'due_date')::date;
      if start_day is null or duration is null or duration < 1 or due_day is null or due_day < start_day then
        raise exception 'Invalid output schedule' using errcode = '22023';
      end if;
      insert into public.project_milestones(project_id, phase_id, workflow_stage_id, name, description, step_order, status, pic_id, start_date, duration_working_days, due_date)
      values (p.id, r.phase_id, d.stage_id, d.title, 'Solution Architect menyiapkan ' || lower(d.title) || '.', d.stage_order, 'CREATED', p.pic_id, start_day, duration, due_day)
      returning * into m;
      insert into public.project_output_documents(project_id, phase_id, document_key, milestone_id, title, is_required, is_selected, status, start_date, duration_working_days, due_date)
      values (p.id, r.phase_id, d.document_key, m.id, d.title, d.is_required, true, 'TO_DO', start_day, duration, due_day);
    end loop;
    if exists (select 1 from unnest(keys) k where not exists (select 1 from public.project_output_documents od where od.project_id = p.id and od.phase_id = r.phase_id and od.document_key = k and od.is_selected)) then
      raise exception 'Output mapping unavailable' using errcode = '55000';
    end if;
    select coalesce(max(step_order), 0) into v_max_prev from public.project_milestones where project_id = p.id and phase_id is distinct from r.phase_id;
    update public.project_milestones pm
    set step_order = ranked.position + v_max_prev, updated_at = pg_catalog.now()
    from (
      select pm2.id,
        pg_catalog.row_number() over (
          order by
            case when ws.default_role = 'SA' then 0 else 1 end,
            coalesce(c.sort_order, 999),
            ws.step_order,
            coalesce(c.document_key, '')
        )::integer as position
      from public.project_milestones pm2
      join public.workflow_stages ws on ws.id = pm2.workflow_stage_id
      left join public.project_output_documents od on od.milestone_id = pm2.id and od.project_id = pm2.project_id
      left join public.output_document_stage_catalog c on c.document_key = od.document_key
      where pm2.project_id = p.id and pm2.phase_id = r.phase_id
    ) ranked
    where pm.id = ranked.id;
    update public.projects set selected_document_keys = to_jsonb(keys), updated_at = clock_timestamp() where id = p.id;
    update public.project_phases set selected_document_keys = to_jsonb(keys) where id = r.phase_id;
    if not exists (select 1 from public.project_milestones where project_id = p.id and phase_id = r.phase_id and status not in ('COMPLETED', 'APPROVED')) then
      perform public.finish_project_phase(p.id, r.phase_id, actor.id);
    end if;
  end if;
  update public.project_scope_changes set status = p_action, reviewed_by = actor.id, reviewed_at = now(), review_note = nullif(btrim(p_payload->>'note'), ''),
    review_request_id = p_request_id, after_state = public.scope_change_state(p.id, r.phase_id) where id = r.id returning * into r;
  insert into public.activity_logs(project_id, user_id, action, description) values (p.id, actor.id, 'PROJECT_SCOPE_' || p_action, 'Project plan change ' || lower(p_action) || ': ' || r.reason);
  perform public.notify_scope_change(r.id, p_action);
  return to_jsonb(r);
end $$;

revoke all on function public.mutate_approved_project_scope(uuid, uuid, text, jsonb, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.mutate_approved_project_scope(uuid, uuid, text, jsonb, uuid, timestamptz) to service_role;

-- ============================================================================
-- 6. Idempotent Backfill: Normalize any existing Pra-Tender & On Submission Tender
--    active/draft phases so every output document has its own 1-to-1 milestone
-- ============================================================================
do $$
declare
  v_phase record;
  v_group record;
  v_doc record;
  v_first boolean;
  v_new_milestone_id uuid;
  v_stage_id uuid;
  v_max_prev integer;
  v_has_in_progress boolean;
  v_first_unapproved uuid;
begin
  for v_phase in
    select distinct p.id as project_id, ph.id as phase_id, ph.phase_key, p.current_scenario_id as scenario_id, p.pic_id
    from public.projects p
    join public.project_phases ph on ph.id = p.active_phase_id and ph.project_id = p.id
    where ph.status in ('DRAFT', 'ACTIVE')
      and ph.phase_key in ('PRA_TENDER', 'ON_SUBMISSION_TENDER')
  loop
    -- Split any milestone currently shared by multiple selected/required outputs
    for v_group in
      select pm.id as milestone_id, pm.workflow_stage_id, pm.start_date, pm.duration_working_days, pm.due_date,
             pm.status, pm.pic_id, pm.started_at, pm.completed_at, pm.updated_at
      from public.project_milestones pm
      join public.project_output_documents od on od.milestone_id = pm.id and od.phase_id = v_phase.phase_id
      where pm.project_id = v_phase.project_id and pm.phase_id = v_phase.phase_id
        and (od.is_required or od.is_selected)
      group by pm.id, pm.workflow_stage_id, pm.start_date, pm.duration_working_days, pm.due_date,
               pm.status, pm.pic_id, pm.started_at, pm.completed_at, pm.updated_at
      having count(od.id) > 1
    loop
      v_first := true;
      for v_doc in
        select od.id as output_id, od.document_key, od.status as output_status, od.reviewed_at,
               coalesce(c.title, od.title) as clean_title, c.stage_key,
               od.start_date as doc_start, od.duration_working_days as doc_duration, od.due_date as doc_due
        from public.project_output_documents od
        left join public.output_document_stage_catalog c on c.document_key = od.document_key
        where od.milestone_id = v_group.milestone_id and od.phase_id = v_phase.phase_id
          and (od.is_required or od.is_selected)
        order by coalesce(c.sort_order, 999), od.document_key
      loop
        select ws.id into v_stage_id
        from public.workflow_stages ws
        where ws.scenario_id = v_phase.scenario_id
          and ws.stage_key = v_doc.stage_key
          and ws.default_role = 'SA'
        limit 1;

        v_stage_id := coalesce(v_stage_id, v_group.workflow_stage_id);

        if v_first then
          update public.project_milestones
          set workflow_stage_id = v_stage_id,
              name = v_doc.clean_title,
              description = 'Solution Architect menyiapkan ' || lower(v_doc.clean_title) || '.',
              status = case
                when v_group.status in ('COMPLETED', 'APPROVED') then v_group.status
                when v_group.status = 'IN_PROGRESS' and v_doc.output_status = 'APPROVED' then 'COMPLETED'
                else v_group.status
              end,
              completed_at = case
                when v_group.status = 'IN_PROGRESS' and v_doc.output_status = 'APPROVED'
                  then coalesce(v_group.completed_at, v_doc.reviewed_at, pg_catalog.now())
                else v_group.completed_at
              end,
              updated_at = pg_catalog.now()
          where id = v_group.milestone_id;
          v_first := false;
        else
          insert into public.project_milestones (
            project_id, phase_id, workflow_stage_id, name, description,
            start_date, duration_working_days, due_date,
            status, pic_id, started_at, completed_at, step_order
          )
          values (
            v_phase.project_id,
            v_phase.phase_id,
            v_stage_id,
            v_doc.clean_title,
            'Solution Architect menyiapkan ' || lower(v_doc.clean_title) || '.',
            coalesce(v_doc.doc_start, v_group.start_date),
            coalesce(v_doc.doc_duration, v_group.duration_working_days),
            coalesce(v_doc.doc_due, v_group.due_date),
            case
              when v_group.status in ('COMPLETED', 'APPROVED') or v_doc.output_status = 'APPROVED' then 'COMPLETED'
              else 'CREATED'
            end,
            coalesce(v_group.pic_id, v_phase.pic_id),
            case
              when v_group.status in ('COMPLETED', 'APPROVED') or v_doc.output_status = 'APPROVED'
                then coalesce(v_group.started_at, v_group.updated_at)
              else null
            end,
            case
              when v_group.status in ('COMPLETED', 'APPROVED') or v_doc.output_status = 'APPROVED'
                then coalesce(v_group.completed_at, v_doc.reviewed_at, pg_catalog.now())
              else null
            end,
            998
          )
          returning id into v_new_milestone_id;

          update public.project_output_documents
          set milestone_id = v_new_milestone_id,
              title = v_doc.clean_title,
              updated_at = pg_catalog.now()
          where id = v_doc.output_id;
        end if;
      end loop;
    end loop;

    -- Ensure single-output SA milestones in this phase also use clean canonical titles
    update public.project_milestones pm
    set name = c.title,
        description = 'Solution Architect menyiapkan ' || lower(c.title) || '.',
        updated_at = pg_catalog.now()
    from public.project_output_documents od
    join public.output_document_stage_catalog c on c.document_key = od.document_key
    where od.milestone_id = pm.id
      and od.project_id = v_phase.project_id
      and od.phase_id = v_phase.phase_id
      and (od.is_required or od.is_selected)
      and pm.name is distinct from c.title;

    -- Remove unused empty SA milestones that have no outputs and no linked history
    delete from public.project_milestones pm
    using public.workflow_stages ws
    where pm.project_id = v_phase.project_id
      and pm.phase_id = v_phase.phase_id
      and ws.id = pm.workflow_stage_id
      and ws.default_role = 'SA'
      and pm.status = 'CREATED'
      and not exists (
        select 1 from public.project_output_documents od
        where od.milestone_id = pm.id and (od.is_required or od.is_selected)
      )
      and not exists (select 1 from public.documents d where d.milestone_id = pm.id)
      and not exists (select 1 from public.milestone_contributions mc where mc.milestone_id = pm.id)
      and not exists (select 1 from public.milestone_deadline_history mdh where mdh.milestone_id = pm.id)
      and not exists (select 1 from public.milestone_deadline_approvals mda where mda.milestone_id = pm.id)
      and not exists (select 1 from public.notifications n where n.milestone_id = pm.id);

    -- Recalculate canonical step_order for the phase
    select coalesce(max(step_order), 0) into v_max_prev
    from public.project_milestones
    where project_id = v_phase.project_id and phase_id is distinct from v_phase.phase_id;

    update public.project_milestones pm
    set step_order = ranked.position + v_max_prev,
        updated_at = pg_catalog.now()
    from (
      select pm2.id,
        pg_catalog.row_number() over (
          order by
            case when ws.default_role = 'SA' then 0 else 1 end,
            coalesce(c.sort_order, 999),
            ws.step_order,
            coalesce(c.document_key, '')
        )::integer as position
      from public.project_milestones pm2
      join public.workflow_stages ws on ws.id = pm2.workflow_stage_id
      left join public.project_output_documents od on od.milestone_id = pm2.id and od.project_id = pm2.project_id
      left join public.output_document_stage_catalog c on c.document_key = od.document_key
      where pm2.project_id = v_phase.project_id and pm2.phase_id = v_phase.phase_id
    ) ranked
    where pm.id = ranked.id and pm.step_order is distinct from (ranked.position + v_max_prev);

    -- If splitting a partially approved active milestone left no IN_PROGRESS milestone while work remains, start the earliest unfinished one
    select exists (
      select 1 from public.project_milestones
      where project_id = v_phase.project_id and phase_id = v_phase.phase_id and status = 'IN_PROGRESS'
    ) into v_has_in_progress;

    if not v_has_in_progress
      and exists (select 1 from public.projects where id = v_phase.project_id and status = 'ACTIVE' and coalesce(is_postponed, false) = false)
      and exists (select 1 from public.project_milestones where project_id = v_phase.project_id and phase_id = v_phase.phase_id and status in ('COMPLETED', 'APPROVED')) then
      select pm.id into v_first_unapproved
      from public.project_milestones pm
      join public.workflow_stages ws on ws.id = pm.workflow_stage_id
      where pm.project_id = v_phase.project_id
        and pm.phase_id = v_phase.phase_id
        and pm.status = 'CREATED'
        and (ws.default_role <> 'SA' or pm.pic_id is not null or v_phase.pic_id is not null)
      order by case when ws.default_role = 'SA' then 0 else 1 end, pm.step_order
      limit 1;

      if v_first_unapproved is not null then
        update public.project_milestones pm
        set status = 'IN_PROGRESS',
            started_at = coalesce(pm.started_at, pg_catalog.now()),
            pic_id = coalesce(pm.pic_id, v_phase.pic_id),
            updated_at = pg_catalog.now()
        where pm.id = v_first_unapproved;
      end if;
    end if;
  end loop;
end $$;

revoke all on function public.sync_phase_output_scope_phase30_core(uuid, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.sync_draft_output_scope_phase30_core(uuid, uuid, text[]) from public, anon, authenticated, service_role;
revoke all on function public.complete_phase_sa_milestone_phase30_core(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.complete_sa_output_milestone_phase30_core(uuid, uuid, boolean) from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
