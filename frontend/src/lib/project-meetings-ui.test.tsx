import assert from 'node:assert/strict';
import Module from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setActiveLanguage, translate } from '../i18n';
import type { Project } from '../types/project';

const originalLoad = (Module as any)._load;
let user = { id: 'sales', role: 'SALES' };
let meetingRows:any[]=[];
let writes: any[] = [];
export async function testProjectMeetingsUi() {
(Module as any)._load = function (name: string, ...args: any[]) {
  if (name.endsWith('/auth-provider')) return { useAuth: () => ({ user }) };
  if (name.endsWith('/language-provider')) return { useLanguage: () => ({ t: translate,formatDate:(value:string)=>value }) };
  if (name.endsWith('/use-calendar')) return {
    useMeetingMutation: () => ({ isError: false, isPending: false, isSuccess: false, reset() {}, mutateAsync: async (v: any) => { writes.push(v); } }),
    useMeetings: () => ({ data: { items: meetingRows, totalPages: 1 }, isLoading: false, isError: false }),
  };
  return originalLoad.call(this, name, ...args);
};
try {
  const { ProjectMeetings, RescheduleMeeting } = require('../components/projects/project-meetings');
  const { Button } = require('../components/ui/button');
  const { Input } = require('../components/ui/input');
  const { MeetingMinutes, MinutesEditor } = require('../components/projects/meeting-minutes');
  // Mirror the project detail API: pic is nested and pic_id is absent.
  const project: Pick<Project, 'id' | 'sales_id' | 'pic' | 'status' | 'is_postponed'> = {
    id: 'project', sales_id: 'sales', status: 'ACTIVE', is_postponed: false,
    pic: { id: 'sa', fullName: 'Assigned SA', email: 'synthetic@example.invalid' },
  };
  const render = (overrides = {}) => renderToStaticMarkup(React.createElement(ProjectMeetings, { project: { ...project, ...overrides } }));
  for (const locale of ['en', 'id'] as const) {
    setActiveLanguage(locale);
    const hasRequest = (html: string) => html.includes(`>${translate('meetings.request')}</button>`);
    assert(hasRequest(render()), 'Sales owner with nested PIC can request a meeting');
    assert(!render().includes(translate('meetings.picRequired')), 'Assigned PIC is not shown as missing');
    assert(!hasRequest(render({ pic: null })));
    assert(render({ pic: null }).includes(translate('meetings.picRequired')));
    assert(!hasRequest(render({ is_postponed: true })));
    assert(!hasRequest(render({ sales_id: 'another-sales' })));
    assert(!hasRequest(render({ status: 'WON' })));
    user = { id: 'head', role: 'HEAD_SA' }; assert(!hasRequest(render()));
    user = { id: 'sa', role: 'SA' }; assert(!hasRequest(render()));
    user = { id: 'sales', role: 'SALES' };
    meetingRows=Array.from({length:7},(_,i)=>({id:'meeting'+i,projectId:project.id,title:'Meeting '+i,startsAt:'2030-01-02T10:00:00Z',endsAt:null,status:'PENDING',revision:1}));
    const meetingsHtml=render();assert.equal((meetingsHtml.match(/<article/g)||[]).length,4);assert(meetingsHtml.includes(translate('taskPreview.all',{count:7})));assert(!meetingsHtml.includes('overflow-y-auto'));assert(!meetingsHtml.includes('max-h-[32rem]'));meetingRows=[];

    // MoM card header action grouping & modal footer/checkbox behavior
    const finishedMeeting:any={id:'m-done',projectId:project.id,title:'Done Meeting',startsAt:'2020-01-02T10:00:00Z',endsAt:'2020-01-02T11:00:00Z',status:'APPROVED',revision:2,minutes:{notes:'Saved notes',decisions:'',followUp:''},minutesUpdatedAt:'2020-01-02T12:00:00Z',minutesAuthor:'Sales'};
    const minutesHtml=renderToStaticMarkup(React.createElement(MeetingMinutes,{meeting:finishedMeeting}));
    assert(minutesHtml.includes('flex flex-wrap items-center gap-2'), 'Export MoM PDF and Edit MoM are grouped in the right header container');
    assert(minutesHtml.includes(translate('meetings.exportMinutes')) && minutesHtml.includes(translate('meetings.editMinutes')));

    const addEditorHtml=renderToStaticMarkup(React.createElement(MinutesEditor,{meeting:{...finishedMeeting,minutes:null},onClose:()=>{}}));
    assert(!addEditorHtml.includes('checked=""') && !addEditorHtml.includes('checked '), 'Add MoM starts with completion checkbox unchecked');
    assert(addEditorHtml.includes('flex items-center justify-end gap-2'), 'MoM modal footer is right-aligned');
    assert(addEditorHtml.includes(`>${translate('common.cancel')}</button>`), 'MoM modal includes Cancel button');
    assert(addEditorHtml.includes(`>${translate('meetings.saveMinutes')}</button>`), 'MoM modal includes Save MoM button');

    const editEditorHtml=renderToStaticMarkup(React.createElement(MinutesEditor,{meeting:finishedMeeting,onClose:()=>{}}));
    assert(editEditorHtml.includes('checked=""') || editEditorHtml.includes('checked '), 'Edit MoM starts with completion checkbox checked by default');
  }

  // Interactive required Location / Meeting Link validation in ProjectMeetings and RescheduleMeeting (EN/ID)
  const expand = (node: any): any[] => {
    if (!node) return [];
    if (Array.isArray(node)) return node.flatMap(expand);
    if (!React.isValidElement(node)) return [node];
    const el = node as React.ReactElement<any>;
    if (typeof el.type === 'function' && el.type.name === 'MeetingLocationField') {
      return expand((el.type as any)(el.props));
    }
    return [el, ...expand(el.props.children)];
  };
  const hooks = { state: React.useState, ref: React.useRef };
  const flush = () => new Promise(r => setImmediate(r));
  try {
    let slots: any[] = [], cursor = 0;
    (React as any).useState = (initial: any) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (v: any) => { slots[index] = typeof v === 'function' ? v(slots[index]) : v; }];
    };
    (React as any).useRef = (initial: any) => slots[cursor++] ??= { current: initial };

    for (const locale of ['en', 'id'] as const) {
      setActiveLanguage(locale);
      slots = [];
      writes = [];
      const renderCreate = () => { cursor = 0; return expand(ProjectMeetings({ project })); };
      const openCreateBtn = renderCreate().find(n => n?.type === Button && React.Children.toArray(n.props.children).includes(translate('meetings.request')));
      assert(openCreateBtn, 'Request meeting button renders');
      openCreateBtn.props.onClick();

      let tree = renderCreate();
      const locLabel = tree.find(n => n?.type === 'label' && expand(n.props.children).some(c => c?.type === 'span' && React.Children.toArray(c.props.children).includes(translate('meetings.location'))));
      assert(locLabel, 'Location label exists');
      const locSpan = expand(locLabel).find(n => n?.type === 'span');
      assert(expand(locSpan).some(n => n?.type === 'span' && n.props?.children === '*' && n.props?.['aria-hidden'] === 'true'), 'Location field displays * required marker');
      let locInput = tree.find(n => n?.type === Input && n.props.id === `meeting-create-location-${project.id}`);
      assert.equal(locInput.props.required, true, 'Location input has required attribute');
      assert.equal(locInput.props.placeholder, undefined, 'Location placeholder must not be added or changed');
      assert(!tree.some(n => n?.props?.role === 'alert' && n.props.children === translate('meetings.locationRequired')), 'No location error before submit');

      const allInputs = tree.filter(n => n?.type === Input);
      allInputs[0].props.onChange({ target: { value: 'Kickoff Meeting' } });
      allInputs[1].props.onChange({ target: { value: '2030-05-01T10:00' } });
      await renderCreate().find(n => n?.type === 'form').props.onSubmit({ preventDefault() {} });
      await flush();
      assert.equal(writes.length, 0, 'Empty location blocks meeting creation');
      tree = renderCreate();
      assert(tree.some(n => n?.props?.role === 'alert' && n.props.children === translate('meetings.locationRequired')), `Shows ${locale} locationRequired error on empty submit`);
      assert.equal(tree.find(n => n?.type === Input && n.props.id === `meeting-create-location-${project.id}`).props['aria-invalid'], true);

      locInput = tree.find(n => n?.type === Input && n.props.id === `meeting-create-location-${project.id}`);
      locInput.props.onChange({ target: { value: '   ' } });
      await renderCreate().find(n => n?.type === 'form').props.onSubmit({ preventDefault() {} });
      await flush();
      assert.equal(writes.length, 0, 'Whitespace-only location blocks meeting creation');
      tree = renderCreate();
      assert(tree.some(n => n?.props?.role === 'alert' && n.props.children === translate('meetings.locationRequired')), `Shows ${locale} locationRequired error on whitespace submit`);

      tree.find(n => n?.type === Input && n.props.id === `meeting-create-location-${project.id}`).props.onChange({ target: { value: '  Google Meet  ' } });
      tree = renderCreate();
      assert(!tree.some(n => n?.props?.role === 'alert' && n.props.children === translate('meetings.locationRequired')), 'Valid location clears error');
      await tree.find(n => n?.type === 'form').props.onSubmit({ preventDefault() {} });
      await flush();
      assert.equal(writes.length, 1, 'Valid non-empty location submits create request');
      assert.equal(writes[0].body.location, 'Google Meet', 'Location is trimmed in create payload');

      // RescheduleMeeting checks
      slots = [];
      writes = [];
      const futureMeeting: any = {
        id: 'm-future', projectId: project.id, projectName: 'Project', picName: 'SA',
        title: 'Kickoff', agenda: '', location: 'Room 1', startsAt: '2030-05-01T10:00:00Z',
        endsAt: null, status: 'APPROVED', revision: 1, reviewNote: null, reviewedAt: null,
      };
      const renderReschedule = () => { cursor = 0; return expand(RescheduleMeeting({ meeting: futureMeeting })); };
      renderReschedule().find(n => n?.type === Button && React.Children.toArray(n.props.children).includes(translate('meetings.reschedule'))).props.onClick();
      let rTree = renderReschedule();
      let rLocInput = rTree.find(n => n?.type === Input && n.props.id === 'meeting-reschedule-location-m-future');
      assert.equal(rLocInput.props.required, true);
      assert.equal(rLocInput.props.placeholder, undefined);
      rTree.filter(n => n?.type === Input)[1].props.onChange({ target: { value: '2030-05-02T10:00' } });
      rLocInput.props.onChange({ target: { value: '   ' } });
      await renderReschedule().find(n => n?.type === 'form').props.onSubmit({ preventDefault() {} });
      await flush();
      assert.equal(writes.length, 0, 'Whitespace location blocks reschedule submission');
      rTree = renderReschedule();
      assert(rTree.some(n => n?.props?.role === 'alert' && n.props.children === translate('meetings.locationRequired')), `Shows ${locale} locationRequired error on reschedule`);
      rTree.find(n => n?.type === Input && n.props.id === 'meeting-reschedule-location-m-future').props.onChange({ target: { value: '  Room 2B  ' } });
      await renderReschedule().find(n => n?.type === 'form').props.onSubmit({ preventDefault() {} });
      await flush();
      assert.equal(writes.length, 1);
      assert.equal(writes[0].body.action, 'RESCHEDULE');
      assert.equal(writes[0].body.location, 'Room 2B');
    }
  } finally {
    (React as any).useState = hooks.state;
    (React as any).useRef = hooks.ref;
  }
  console.log('Meeting request visibility: actual nested PIC DTO, missing PIC, ownership, roles and project state passed in EN/ID.');
} finally {
  (Module as any)._load = originalLoad;
  setActiveLanguage('en');
}
}
