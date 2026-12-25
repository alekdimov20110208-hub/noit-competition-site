import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/app.ts';
import {createEventReadService,type EventService} from '../src/events/service.ts';
const event='00000000-0000-4000-8000-000000000001';
async function fixture(role='ORGANIZER',active=true,authenticated=true,archived=false){
 let reads=0;const rows=active?[{id:event,name:'Synthetic seminar',start_date:'2027-02-13',end_date:'2027-02-14',timezone:'Europe/Sofia',archived_at:archived?new Date():null,version:1,created_at:new Date(),updated_at:new Date(),member_id:'00000000-0000-4000-8000-000000000011',access_role:role}]:[];
 const events=createEventReadService({query:async(_sql,values)=>{reads++;assert.deepEqual(values,['synthetic-owner']);return {rows};}});
 const app=createApp({checkDatabase:async()=>{throw Error('Readiness forbidden in this test');},authentication:{baseURL:'http://127.0.0.1',auth:{api:{getSession:async()=>authenticated?{user:{id:'synthetic-owner',name:'Synthetic',email:'owner@example.invalid',active:true}}:null},handler:async()=>new Response(null,{status:404})}},events:events as EventService});
 return {app,reads:()=>reads,rows};
}
for(const [name,role,active,auth,archived,allowed] of [
 ['designated active Organizer','ORGANIZER',true,true,false,true],['Member denied','MEMBER',true,true,false,false],['inactive member denied','ORGANIZER',false,true,false,false],['anonymous denied','ORGANIZER',true,false,false,false],['archived event denied','ORGANIZER',true,true,true,false]] as const)test(name,async()=>{const f=await fixture(role,active,auth,archived);try{const response=await f.app.inject({url:`/api/events/${event}/seminar-preview`});assert.equal(response.statusCode,auth?200:401);if(auth)assert.equal(!!response.json().preview,allowed);assert.equal(f.reads(),auth?1:0);assert.match(String(response.headers['cache-control']),/no-store/);}finally{await f.app.close();}});
test("DP01 • a designated simulation still requires a compatible stored profile", async () => {
  const f = await fixture();
  try {
    for (const [key, version, expected] of [
      ["aikido", 1, true],
      ["aikido", 2, false],
      ["boxing", 1, false],
      ["karate", 1, false],
      ["bjj", 1, false],
      ["unknown", 1, false],
    ] as const) {
      Object.assign(f.rows[0]!, { profile: { key, version } });
      const result = await f.app.inject({ url: `/api/events/${event}/seminar-preview` });
      assert.equal(result.statusCode, 200);
      assert.equal(Boolean(result.json().preview), expected);
    }
    assert.equal(f.reads(), 6);
  } finally {
    await f.app.close();
  }
});
test('nondesignated event and activation query cannot enable preview',async()=>{const f=await fixture();try{assert.equal((await f.app.inject({url:'/api/events/00000000-0000-4000-8000-000000000002/seminar-preview'})).json().preview,null);assert.equal(f.reads(),0);assert.equal((await f.app.inject({url:`/api/events/${event}/seminar-preview?enabled=1&role=ORGANIZER`})).statusCode,400);}finally{await f.app.close();}});
test('fresh authoritative role reads revoke an existing grant',async()=>{const f=await fixture();try{assert((await f.app.inject({url:`/api/events/${event}/seminar-preview`})).json().preview);f.rows[0]!.access_role='MEMBER';assert.equal((await f.app.inject({url:`/api/events/${event}/seminar-preview`})).json().preview,null);assert.equal(f.reads(),2);}finally{await f.app.close();}});
test('preview has no mutation endpoint or response-body role override',async()=>{const f=await fixture('MEMBER');try{const response=await f.app.inject({method:'POST',url:`/api/events/${event}/seminar-preview`,payload:{role:'ORGANIZER',userId:'synthetic-owner'}});assert.equal(response.statusCode,404);assert.equal(f.reads(),0);}finally{await f.app.close();}});
