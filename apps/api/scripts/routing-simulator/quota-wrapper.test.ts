import { test, expect, vi, beforeEach } from "vitest";
import { admitManagedProvider, clearProviderRateLimitConfigCacheForTests } from "../../src/core/provider-rate-limits";
const state=vi.hoisted(()=>({queries:0,binding:true,acquireLease:vi.fn(),tasks:[] as Promise<unknown>[],row:{provider_id:"p",enabled:true,requests_per_minute:10}}));
vi.mock("@core/catalogue-revision",()=>({knownCatalogueRevision:()=>null}));
vi.mock("@/runtime/env",()=>({
  getBindings:()=>state.binding?{PROVIDER_RATE_LIMITS:{getByName:()=>({acquireLease:state.acquireLease,returnLeases:async()=>{}})}}:{},
  getBindingsIfConfigured:()=>null,
  getCache:()=>({get:async()=>null,put:async()=>{}}),
  dispatchBackground:(task:Promise<unknown>)=>state.tasks.push(task),
  getSupabaseAdmin:()=>({from:(table:string)=>{
    if(table!=="provider_rate_limits") throw new Error("Unexpected database table");
    state.queries++;
    return {select:()=>({eq:async()=>({data:[state.row],error:null})})};
  }}),
}));
async function admit() {
  const result = await admitManagedProvider("p", 0);
  while (state.tasks.length) await Promise.all(state.tasks.splice(0));
  return result;
}
beforeEach(()=>{clearProviderRateLimitConfigCacheForTests();state.queries=0;state.binding=true;state.acquireLease.mockReset();});
test("configured local quota rejection preserves its retry window",async()=>{
  const denial = {allowed:false,reason:"requests_per_minute",retryAfterSeconds:15,reservation:null};
  state.acquireLease.mockResolvedValue({ok:false,denial});
  expect(await admit()).toEqual({...denial,source:"coordinator"});
});
test("documents fail-open admission when quota coordination is unavailable",async()=>{
  state.acquireLease.mockRejectedValue(new Error("synthetic coordinator unavailable"));
  const log=vi.spyOn(console,"error").mockImplementation(()=>{});
  try {expect(await admit()).toMatchObject({allowed:true,source:"fail_open"});expect(log).toHaveBeenCalled();}
  finally {log.mockRestore();}
  state.binding=false;
  expect((await admit()).allowed).toBe(true);
});
test("quota configuration remains cached for sixty seconds",async()=>{
  vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(1_800_000_000_000);
  state.acquireLease.mockImplementation(async()=>({ok:true,lease:{
    id:crypto.randomUUID(),requests:2,units:null,expiresAt:Date.now()+50_000,meta:{minuteWindow:1,dayWindow:1},
  }}));
  try {
    expect((await admit()).source).toBe("coordinator");
    vi.setSystemTime(Date.now()+59_000);await admit();expect(state.queries).toBe(1);
    vi.setSystemTime(Date.now()+1001);await admit();expect(state.queries).toBe(2);
  } finally {vi.useRealTimers();}
});
