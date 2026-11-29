import {usePreferences} from './i18n.tsx';
import type {SeminarSnapshot,TrainingSession} from '../generated-domain/types.ts';
export function useCopy(){const p=usePreferences();const c=(bg:string,en:string)=>p.language==='bg'?bg:en;
 const person=(s:SeminarSnapshot,id:string)=>{const name=s.instructors.find(i=>i.id===id)?.label??id;return ({'Instructor Alpha':c('Алекс Иванов','Alex Ivanov'),'Instructor Beta':c('Елена Димитрова','Elena Dimitrova'),'Instructor Gamma':c('Никола Георгиев','Nikola Georgiev')} as Record<string,string>)[name]??name;};
 const group=(s:SeminarSnapshot,id:string)=>p.label(s.groups.find(g=>g.id===id)?.label??id);
 const zone=(s:SeminarSnapshot,id:string)=>{const name=s.zones.find(z=>z.id===id)?.label??id;return name==='Tatami Alpha'?c('Голямо татами','Main tatami'):name==='Tatami Beta'?c('Малко татами','Small tatami'):p.label(name);};
 const club=(s:SeminarSnapshot,id:string)=>{const name=s.clubs.find(x=>x.id===id)?.label??id;return name==='Club Alpha'?c('Айкидо клуб Север','North Aikido Club'):name==='Club Beta'?c('Айкидо клуб Юг','South Aikido Club'):name;};
 const practice=(value:string)=>value==='tai-jutsu'?c('Айкидо · Основи','Aikido · Foundations'):value==='jo'?c('Техника с джо','Jo practice'):c('Техника с бокен','Bokken practice');
 const training=(s:SeminarSnapshot,x:TrainingSession)=>`${practice(x.practiceType)} · ${s.relationships.filter(r=>r.kind==='session_group'&&r.sessionId===x.id).map(r=>r.kind==='session_group'?group(s,r.groupId):'').join(', ')}`;
 const date=(value:string)=>new Intl.DateTimeFormat(p.language==='bg'?'bg-BG':'en-GB',{timeZone:'Europe/Sofia',day:'numeric',month:'long'}).format(new Date(value.length===10?value+'T12:00:00+02:00':value));
 const interval=(x:{startAt:string;endAt:string})=>`${p.time(x.startAt)}–${p.time(x.endAt)}`;
 const task=(s:SeminarSnapshot,id:string)=>{const name=s.taskReferences.find(t=>t.id===id)?.title??id;const names:Record<string,string>={'Review teaching roster':c('Преглед на преподавателския състав','Review teaching roster'),'Review G1 briefing':c('Инструктаж на основната група','Fundamentals group briefing'),'Review G2 weapons briefing':c('Инструктаж за работа с оръжия','Weapons practice briefing'),'Publish final program':c('Публикуване на окончателната програма','Publish final program'),'Prepare zone Z2':c('Подготовка на малкото татами','Prepare small tatami'),'Arrange refreshments':c('Освежителни напитки','Arrange refreshments')};return names[name]??p.label(name);};
 return {...p,c,person,group,zone,club,practice,training,date,interval,task};
}
export type Section='program'|'people'|'resources'|'problems';
