-- Phase 52: Reconcile any phase milestone step_order where SALES / TENDER_PROCESS precedes SA milestones
begin;

do $$
declare
  v_phase record;
  v_max_prev integer;
begin
  for v_phase in
    select distinct pm.project_id, pm.phase_id
    from public.project_milestones pm
    join public.workflow_stages ws on ws.id = pm.workflow_stage_id
    where pm.phase_id is not null
      and (ws.default_role = 'SALES' or ws.stage_key = 'TENDER_PROCESS')
      and exists (
        select 1
        from public.project_milestones pm_sa
        join public.workflow_stages ws_sa on ws_sa.id = pm_sa.workflow_stage_id
        where pm_sa.project_id = pm.project_id
          and pm_sa.phase_id = pm.phase_id
          and ws_sa.default_role = 'SA'
          and pm_sa.step_order >= pm.step_order
      )
  loop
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
    where pm.id = ranked.id
      and pm.step_order is distinct from (ranked.position + v_max_prev);
  end loop;
end $$;

commit;
