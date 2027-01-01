import {afterEach,describe,expect,it,vi} from "vitest";
import {syncProviderCatalog} from "./provider-catalog-sync";
vi.mock("@/data/supabase",()=>({getDataClient:vi.fn()}));
import {getDataClient} from "@/data/supabase";
describe("catalog refresh execution",()=>{
 afterEach(()=>vi.restoreAllMocks());
 function client(requested:boolean,duplicate=false,receiptStatus="applied",claim=true,newerApplied=false,editDuringRenewal=false,lastSha:string|null=null){
  const source={last_catalog_sha256:lastSha,provider_slug:"sample",status:"active",management_mode:"remote",catalog_url:"https://example.invalid/models?format=phaseo",etag:'"previous"',last_modified:"Mon, 05 Oct 2026 00:00:00 GMT",poll_interval_seconds:3600,consecutive_failures:0,updated_at:"2026-10-07T00:00:00Z"};
  const writes:Array<{table:string;values:Record<string,unknown>;filters:Array<[string,unknown]>}>=[];
  let renewals=0;
  function query(table:string){let write:typeof writes[number]|undefined;let inserting=false;let newer=false;
   const result=()=>({data:table==="provider_catalog_sources"?{...source,updated_at:`2026-10-07T00:00:0${renewals}Z`,catalog_overrides:editDuringRenewal&&renewals?{"sample/model":{availability:{value:"not_ready"}}}:{}}:table==="provider_catalog_sync_runs"?(newer?(newerApplied?{id:"run-2"}:null):{id:"run-1",status:receiptStatus,created_at:"2026-10-06T00:00:00Z"}):[],error:table==="provider_catalog_sync_runs"&&inserting&&duplicate?{code:"23505"}:null});
   const builder={select:()=>builder,in:()=>builder,limit:()=>builder,gt:()=>{newer=true;return builder;},eq:(key:string,value:unknown)=>{write?.filters.push([key,value]);return builder;},update:(values:Record<string,unknown>)=>{write={table,values,filters:[]};writes.push(write);return builder;},insert:()=>{inserting=true;return builder;},maybeSingle:async()=>result(),single:async()=>result(),then:(resolve:(value:unknown)=>unknown)=>Promise.resolve(result()).then(resolve)};
   return builder;
  }
  const rpc=vi.fn(async(name:string,args?:Record<string,unknown>)=>{
   if(name==="renew_provider_catalog_sync")renewals++;
   if(name==="apply_provider_catalog_feed_snapshot"&&args?.p_expected_version!==`2026-10-07T00:00:0${renewals}Z`)return {data:null,error:{message:"provider_catalog_version_conflict"}};
   return {data:name==="claim_provider_catalog_sync"?claim:name==="consume_provider_catalog_refresh"?requested:name==="apply_provider_catalog_feed_snapshot"?1:true,error:null};
  });
  vi.mocked(getDataClient).mockReturnValue({from:query,rpc} as never);return {rpc,writes};
 }
 it.each([false,true])("purges public policy caches after an applied legacy snapshot; purge failure=%s",async(fail)=>{
  const {rpc}=client(true);
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]}));
  const purge=vi.fn(async()=>{expect(rpc).toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());if(fail)throw new Error("purge unavailable");return {success:true};});
  expect((await syncProviderCatalog({} as never,"sample","poll",undefined,{cache:{purge}})).status).toBe("applied");
  expect(purge).toHaveBeenCalledWith({tags:expect.arrayContaining(["web-api-models","web-api-gateway-models","web-api-model-pricing","web-api-model-details","web-api-compare"])});
 });
 it("fetches the full feed after approval even when its ETag is unchanged",async()=>{
  const {rpc}=client(true);const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",name:"Model",capabilities:["responses"],availability:"not_ready"}]}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("applied");
  expect(fetchMock.mock.calls.find(([input])=>String(input).startsWith("https://example.invalid/"))?.[1]?.headers).not.toHaveProperty("if-none-match");
  expect(rpc).toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.objectContaining({p_provider_slug:"sample"}));
 });
 it("uses validators for ordinary polling and preserves edits arriving during a 304",async()=>{
  const {rpc,writes}=client(false);const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):new Response(null,{status:304}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("not_modified");
  expect(fetchMock.mock.calls.find(([input])=>String(input).startsWith("https://example.invalid/"))?.[1]?.headers).toHaveProperty("if-none-match",'"previous"');
  expect(rpc.mock.calls.filter(([name])=>name==="consume_provider_catalog_refresh")).toHaveLength(1);
  expect(writes.find(write=>"next_poll_at" in write.values)?.filters).toContainEqual(["refresh_requested",false]);
 });
 it.each([[false,"poll","not_modified"],[true,"poll","applied"],[false,"webhook","applied"]] as const)("skips an unchanged feed only on a plain poll (refresh requested=%s, trigger=%s)",async(requested,trigger,expected)=>{
  const body=JSON.stringify({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]});
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body));
  const sha=Array.from(new Uint8Array(digest),(byte)=>byte.toString(16).padStart(2,"0")).join("");
  const {rpc,writes}=client(requested,false,"failed",true,false,false,sha);
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):new Response(body,{headers:{"content-type":"application/json"}}));
  expect((await syncProviderCatalog({} as never,"sample",trigger,trigger==="webhook"?"event-9":undefined)).status).toBe(expected);
  if(expected==="not_modified"){
   expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
   expect(writes.find(write=>write.table==="provider_catalog_sync_runs"&&write.values.status==="not_modified")?.values.validation_summary).toEqual({reason:"catalog_unchanged"});
  }else expect(rpc).toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
 });
 it("applies a changed feed on a plain poll",async()=>{
  const {rpc}=client(false,false,"applied",true,false,false,"0".repeat(64));
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("applied");
  expect(rpc).toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
 });
 it("uses the post-heartbeat version without accepting concurrent catalog edits",async()=>{
  const {rpc,writes}=client(true,false,"applied",true,false,true);
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("not_modified");
  expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
  expect(writes.some(write=>write.values.refresh_requested===true)).toBe(true);
 });
 it("does not fetch or reapply duplicate webhook events",async()=>{
  const {rpc}=client(false,true);const fetchMock=vi.spyOn(globalThis,"fetch");
  expect((await syncProviderCatalog({} as never,"sample","webhook","event-1")).status).toBe("duplicate");
  expect(fetchMock).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
 });
 it.each(["failed","processing"])("retries a %s receipt after obtaining the provider lease",async(status)=>{
  const {rpc,writes}=client(false,true,status);
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]}));
  expect((await syncProviderCatalog({} as never,"sample","webhook","event-1")).status).toBe("applied");
  expect(writes.find(write=>write.table==="provider_catalog_sync_runs"&&write.values.status==="processing")?.filters).toContainEqual(["status",status]);
  expect(rpc).toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.objectContaining({p_run_id:"run-1"}));
 });
 it.each(["failed","processing"])("does not reclaim a superseded %s receipt",async(status)=>{
  const {rpc,writes}=client(false,true,status,true,true);const fetchMock=vi.spyOn(globalThis,"fetch");
  expect((await syncProviderCatalog({} as never,"sample","webhook","event-1")).status).toBe("duplicate");
  expect(fetchMock).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
  expect(writes.some(write=>write.table==="provider_catalog_sync_runs")).toBe(false);
 });
 it("keeps rejected deliveries terminal",async()=>{
  client(false,true,"rejected");const fetchMock=vi.spyOn(globalThis,"fetch");
  expect((await syncProviderCatalog({} as never,"sample","webhook","event-1")).status).toBe("duplicate");
  expect(fetchMock).not.toHaveBeenCalled();
 });
 it("does not reclaim a receipt while another provider sync holds the lease",async()=>{
  const {rpc,writes}=client(false,true,"processing",false);const fetchMock=vi.spyOn(globalThis,"fetch");
  expect((await syncProviderCatalog({} as never,"sample","webhook","event-1")).status).toBe("busy");
  expect(fetchMock).not.toHaveBeenCalled();expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
  expect(writes.some(write=>write.table==="provider_catalog_sync_runs")).toBe(false);
 });
 it.each([[true,{"upstream-a":false}],[false,undefined]])("passes EmpirioLabs native_inference as a routing signal; list loads=%s",async(loads,expected)=>{
  const {rpc}=client(true);
  const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>{const url=String(input);
   if(url.startsWith("https://cloudflare-dns.com/"))return Response.json({Answer:[{type:1,data:"93.184.216.34"}]});
   if(url==="https://api.empiriolabs.ai/v1/models")return loads?Response.json({data:[{id:"upstream-a",native_inference:false},{id:"other",native_inference:true}]}):new Response("unavailable",{status:503});
   return Response.json({data:[{id:"sample/model",provider_model_slug:"upstream-a",capabilities:["responses"],availability:"not_ready"}]});});
  expect((await syncProviderCatalog({} as never,"empiriolabs","poll")).status).toBe("applied");
  expect(fetchMock.mock.calls.some(([input])=>String(input)==="https://api.empiriolabs.ai/v1/models")).toBe(true);
  const applied=rpc.mock.calls.find(([name])=>name==="apply_provider_catalog_feed_snapshot")?.[1] as {p_models:Array<{routingSignals?:{nativeInference:Record<string,boolean>}}>;p_feed_models:unknown[]};
  expect(applied.p_models[0].routingSignals?.nativeInference).toEqual(expected);
  expect(JSON.stringify(applied.p_feed_models)).not.toContain("routingSignals");
 });
 it.each([[true,1],[true,0],[false,0]])("applies EmpirioLabs routing signals on a 304; list loads=%s, routes changed=%s",async(loads,changed)=>{
  const {rpc}=client(false);
  rpc.mockImplementation(async(name:string)=>({data:name==="claim_provider_catalog_sync"?true:name==="consume_provider_catalog_refresh"?false:name==="apply_provider_catalog_routing_signals"?changed:true,error:null}));
  vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>{const url=String(input);
   if(url.startsWith("https://cloudflare-dns.com/"))return Response.json({Answer:[{type:1,data:"93.184.216.34"}]});
   if(url==="https://api.empiriolabs.ai/v1/models")return loads?Response.json({data:[{id:"upstream-a",native_inference:false}]}):new Response("unavailable",{status:503});
   return new Response(null,{status:304});});
  const purge=vi.fn(async()=>({success:true}));
  expect((await syncProviderCatalog({} as never,"empiriolabs","poll",undefined,{cache:{purge}})).status).toBe("not_modified");
  const calls=rpc.mock.calls.filter(([name])=>name==="apply_provider_catalog_routing_signals");
  if(loads)expect(calls).toEqual([["apply_provider_catalog_routing_signals",{p_provider_slug:"empiriolabs",p_routing_signals:{source:"https://api.empiriolabs.ai/v1/models",nativeInference:{"upstream-a":false}}}]]);
  else expect(calls).toHaveLength(0);
  expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_feed_snapshot",expect.anything());
  expect(purge).toHaveBeenCalledTimes(changed?1:0);
 });
 it("does not fetch the EmpirioLabs model list on a 304 for other providers",async()=>{
  const {rpc}=client(false);
  const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):new Response(null,{status:304}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("not_modified");
  expect(fetchMock.mock.calls.some(([input])=>String(input).includes("empiriolabs"))).toBe(false);
  expect(rpc).not.toHaveBeenCalledWith("apply_provider_catalog_routing_signals",expect.anything());
 });
 it("does not fetch the EmpirioLabs model list for other providers",async()=>{
  client(true);
  const fetchMock=vi.spyOn(globalThis,"fetch").mockImplementation(async(input)=>String(input).startsWith("https://cloudflare-dns.com/")?Response.json({Answer:[{type:1,data:"93.184.216.34"}]}):Response.json({data:[{id:"sample/model",capabilities:["responses"],availability:"not_ready"}]}));
  expect((await syncProviderCatalog({} as never,"sample","poll")).status).toBe("applied");
  expect(fetchMock.mock.calls.some(([input])=>String(input).includes("empiriolabs"))).toBe(false);
 });
});
