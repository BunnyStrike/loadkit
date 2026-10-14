// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { createSignedCatalog } from './signed-catalog';
const services: ReturnType<typeof createSignedCatalog>[] = [];
afterEach(() => { for (const s of services.splice(0)) s.dispose(); vi.useRealTimers(); });
function service(cache: Parameters<typeof createSignedCatalog>[0]['cache']) {
 const s = createSignedCatalog({ cache, readSeed: async () => [] }); services.push(s); return s;
}
it('revalidates every read and distinguishes unavailable from first use', async () => {
 const current = vi.fn().mockResolvedValueOnce(null).mockRejectedValue(new Error('damaged'));
 const s = service({ current, refresh: vi.fn() });
 expect((await s.read()).status.source).toBe('bundled-seed');
 expect((await s.read()).status.source).toBe('unavailable');
 expect(current).toHaveBeenCalledTimes(2);
});
import { rmSync, readdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { desktopFixture, NOW, HOUR, recipeId } from './fixtures/signed-catalog-v3';
import { readCatalogConfig, configuredCatalog, attachCatalogStatus } from './signed-catalog';
import { joinLibrary } from './library-join';
const roots: string[] = [];
afterEach(() => { roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
async function fixture(empty = false) { const f = await desktopFixture(empty ? { schemaVersion: 2, games: [] } : undefined); roots.push(f.root); return f; }
function track(s: ReturnType<typeof createSignedCatalog>) { services.push(s); return s; }
function barrier<T>() { let resolve!: (value:T)=>void; const promise=new Promise<T>(r=>{resolve=r;}); return {promise,resolve}; }
const tick = async () => { for(let i=0;i<10;i++) await Promise.resolve(); };
it('strict config, final symlink, directory, old config and oversized bytes never fall back', async () => {
 const f=await fixture(), path=join(f.root,'trust.json'); writeFileSync(path,JSON.stringify(f.trust)); expect(readCatalogConfig(path)).toEqual(f.trust);
 symlinkSync(path,join(f.root,'link')); expect(()=>readCatalogConfig(join(f.root,'link'))).toThrow(); expect(()=>readCatalogConfig(f.root)).toThrow();
 expect(()=>readCatalogConfig('relative')).toThrow();
 for(const text of [JSON.stringify({origin:f.trust.catalogOrigin,keys:{}}),' '.repeat(65537)]) {
 writeFileSync(path,text); expect(()=>readCatalogConfig(path)).toThrow(); const seed=vi.fn(); const s=track(configuredCatalog(f.root,path,seed,()=>{}));
 expect((await s.read()).status).toMatchObject({source:'unavailable',errorCode:'configuration'});expect(seed).not.toHaveBeenCalled();
 }
});
it('real cache revalidates second-process withdrawal and corruption without seed fallback', async () => {
 const f=await fixture(); await f.cache().refresh(); const seed=vi.fn().mockResolvedValue([]);
 const s=track(createSignedCatalog({cache:f.cache(),readSeed:seed,now:f.now}));
 const first=await s.read();expect(first.games[0].recipes).toHaveLength(1);expect(first.games[0].readOnlyCatalog).toBeUndefined();expect(first.status.mode).toBe('verified');
 expect(Object.isFrozen(first.games[0].recipes[0].steps[0])).toBe(true);
 expect(JSON.stringify(first)).not.toMatch(/releaseKeys|privateKey|sourceUrl/);
 f.revoke();await f.cache().refresh(); expect((await s.read()).games[0].recipes).toEqual([]);
 const directory=join(f.root,'loadkit','public-catalog-v3',readdirSync(join(f.root,'loadkit','public-catalog-v3'))[0]);
 const snapshots=join(directory,'snapshots');const name=readdirSync(snapshots).find(n=>n.endsWith('.sqlite'))!;writeFileSync(join(snapshots,name),'damaged');
 expect((await s.read()).status.source).toBe('unavailable');expect(seed).not.toHaveBeenCalled();
 expect((await s.refresh()).games[0].recipes).toEqual([]);
});
it('authenticates offline restart, expiry, raised minima, key removal and stable namespace', async () => {
 const f=await fixture(); await f.cache().refresh(); const ns=()=>readdirSync(join(f.root,'loadkit','public-catalog-v3'));
 const before=ns();f.offline();f.setClock(NOW+25*HOUR);
 const s=track(createSignedCatalog({cache:f.cache(),readSeed:async()=>[],now:f.now}));expect((await s.read()).status).toMatchObject({source:'signed-cache',policyFresh:false});
 expect((await s.refresh()).status.errorCode).toBe('network');
 f.trust.minimumReleaseVersion=2;expect((await track(createSignedCatalog({cache:f.cache(),readSeed:async()=>[],now:f.now})).read()).status).toMatchObject({source:'unavailable',errorCode:'admission'});expect(ns()).toEqual(before);
 f.trust.minimumReleaseVersion=1;f.trust.releaseKeys={other:{role:'release',publicKey:f.policyKey.raw}};
 expect((await track(createSignedCatalog({cache:f.cache(),readSeed:async()=>[],now:f.now})).read()).status.source).toBe('unavailable');expect(ns()).toEqual(before);
});
it('genuine first use exposes only copied identity metadata; valid empty never reads seed', async()=>{
 const f=await fixture(true); const seed=vi.fn().mockResolvedValue([{id:'seed',name:'Seed',art:{},recipes:[{id:'bad'}],appleSilicon:[{}]}]);
 const s=track(createSignedCatalog({cache:f.cache(),readSeed:seed,now:f.now})); const first=await s.read();expect(first.games[0]).not.toHaveProperty('appleSilicon');expect(first.games[0].recipes).toEqual([]);
 await f.cache().refresh();seed.mockClear(); expect(await s.read()).toMatchObject({games:[],status:{source:'signed-cache',snapshotVerified:true}});expect(seed).not.toHaveBeenCalled();
 const broken=track(createSignedCatalog({cache:{current:async()=>null,refresh:vi.fn()},readSeed:async()=>{throw Error('badseed');}}));expect((await broken.read()).status.source).toBe('unavailable');
});
it('single active call, next-read batching and refresh failure re-observation are bounded',async()=>{
 const gate=barrier<null>();let active=0,max=0;const order:string[]=[];
 const current=vi.fn(async()=>{max=Math.max(max,++active);order.push('read');try{return current.mock.calls.length===1?await gate.promise:null;}finally{active--;}});
 const refresh=vi.fn(async()=>{max=Math.max(max,++active);order.push('refresh');active--;throw Error('may have committed');});
 const s=service({current,refresh});const first=s.read();await tick();const second=s.read();const third=s.status();const update=s.refresh();expect(s.refresh()).toBe(update);
 gate.resolve(null);await Promise.all([first,second,third,update]); expect(max).toBe(1);expect(order).toEqual(['read','refresh','read']);expect(current).toHaveBeenCalledTimes(2);
});
it('post-refresh reads reflect committed data even if refresh rejects, with unchanged events bounded',async()=>{
 const f=await fixture();let accepted=await f.cache().refresh();let changed=0;
 const current=vi.fn(async()=>accepted);const s=track(createSignedCatalog({cache:{current,refresh:async()=>{f.revoke();accepted=await f.cache().refresh();throw Error('after commit');}},readSeed:async()=>[],now:f.now,onChanged:()=>{changed++;if(changed<8)void s.status();}}));
 await s.read();await tick();expect(changed).toBe(1);expect(current.mock.calls.length).toBeLessThanOrEqual(2);
 const view=await s.refresh();await tick();expect(view.games[0].recipes).toEqual([]);expect(changed).toBeLessThanOrEqual(3);
});
it('quit aborts active and queued work, suppresses late publication and retries',async()=>{
 vi.useFakeTimers(); const gate=barrier<null>();let signal:AbortSignal|undefined;const changed=vi.fn();
 const s=track(createSignedCatalog({cache:{current:async input=>{signal=input;return gate.promise;},refresh:vi.fn()},readSeed:async()=>[],onChanged:changed}));
 const first=s.read();await tick();const second=s.read();const a=expect(first).rejects.toThrow('disposed'),b=expect(second).rejects.toThrow('disposed');s.dispose();await Promise.all([a,b]);expect(signal?.aborted).toBe(true);gate.resolve(null);await tick();expect(changed).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);await expect(s.read()).rejects.toThrow('disposed');
});
it('local expiry timer and network backoff do not create repeated immediate reads',async()=>{
 vi.useFakeTimers();vi.setSystemTime(NOW); const f=await fixture();await f.cache().refresh();const result=(await f.cache().current())!;
 const current=vi.fn(async()=>result),refresh=vi.fn(async()=>{throw Error('offline');});const s=track(createSignedCatalog({cache:{current,refresh},readSeed:async()=>[],now:Date.now,random:()=>1}));
 await s.start();expect(refresh).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(3000);expect(refresh).toHaveBeenCalledTimes(1);
 expect((await s.status()).nextRefreshAt).toBe(NOW+3000+36000);
 for(let i=0;i<7;i++)await s.refresh();const status=await s.status();expect(status.nextRefreshAt! - Date.now()).toBe(1080000);
 vi.setSystemTime(NOW+25*HOUR);await vi.advanceTimersByTimeAsync(300000);expect((await s.status()).policyFresh).toBe(false);expect(current.mock.calls.length).toBeLessThan(30);
});
it('same observation status survives unmatched identities and fallback rows without touching user files',async()=>{
 const f=await fixture();for(const name of ['library','account','save','receipt','v1-pointer'])writeFileSync(join(f.root,name),name);
 const s=track(createSignedCatalog({cache:{current:async()=>{throw Error('damage');},refresh:vi.fn()},readSeed:async()=>[]})); const view=await s.read();
 const installed={appId:'123',name:'Owned fixture',installDir:'/fixture',store:'steam' as const};
 const rows=attachCatalogStatus(joinLibrary([installed],view.games,'generic-desktop'),view.status);
 expect(rows[0]).toMatchObject({game:null,catalogStatus:{source:'unavailable'},installed:{appId:'123'},applicableRecipes:[]});
 const fallback=attachCatalogStatus(joinLibrary([installed],view.games,'generic-desktop'),view.status);expect(fallback[0].catalogStatus).toEqual(view.status);
 s.dispose();for(const name of ['library','account','save','receipt','v1-pointer'])expect(readFileSync(join(f.root,name),'utf8')).toBe(name);
});
it('missing existing database remains unavailable and clock floor cannot be promoted',async()=>{
 const f=await fixture();await f.cache().refresh();const s=track(createSignedCatalog({cache:f.cache(),readSeed:vi.fn().mockResolvedValue([]),now:f.now}));
 f.setClock(NOW-600000);expect((await s.read()).status).toMatchObject({policyFresh:false,freshnessReason:'clock-behind'});
 const directory=join(f.root,'loadkit','public-catalog-v3',readdirSync(join(f.root,'loadkit','public-catalog-v3'))[0]);rmSync(join(directory,'state.sqlite'));
 expect((await s.read()).status.source).toBe('unavailable');expect((await s.refresh()).status.source).toBe('unavailable');
});
it('unavailable status covers owned stores and manual identities; valid empty is distinct',async()=>{
 const f=await fixture(true);await f.cache().refresh();const s=track(createSignedCatalog({cache:f.cache(),readSeed:async()=>[],now:f.now}));const view=await s.read();
 const identities=joinLibrary([{appId:'manual',name:'Manual',installDir:'/fixture',store:'manual'}],[], 'generic-desktop',[{appId:'steam',name:'Steam'}],[{appId:'gog',name:'GOG'}],[{appId:'epic',name:'Epic'}]);
 const rows=attachCatalogStatus(identities,view.status);expect(rows).toHaveLength(4);expect(rows.every(r=>r.game===null&&r.catalogStatus?.source==='signed-cache'&&r.applicableRecipes.length===0)).toBe(true);
});

it('first run with no accepted copy and no network shows the unavailable catalog from seed metadata only; it never reaches for another source', async () => {
 const f=await fixture(); f.offline(); const seed=vi.fn().mockResolvedValue([{id:'seed',name:'Seed',art:{},steamAppId:'1',recipes:[{id:'x'}]}]);
 const legacy=vi.fn(); const original=globalThis.fetch; globalThis.fetch=legacy as never;
 try {
  const s=track(createSignedCatalog({cache:f.cache(),readSeed:seed,now:f.now}));
  const first=await s.read(); expect(first.status).toMatchObject({source:'bundled-seed',snapshotVerified:false,mode:'read-only'});
  expect(first.games.map(g=>g.id)).toEqual(['seed']); expect(first.games[0].recipes).toEqual([]); expect(first.games[0].readOnlyCatalog?.recipes).toEqual([]);
  const after=await s.refresh(); expect(after.status).toMatchObject({source:'bundled-seed',errorCode:'network'}); expect(after.games[0].recipes).toEqual([]);
 } finally { globalThis.fetch=original; }
 expect(legacy).not.toHaveBeenCalled();
});
it('once a verified copy exists, a failing network keeps serving it, installable, with the failure surfaced', async () => {
 const f=await fixture(); await f.cache().refresh(); f.offline();
 const s=track(createSignedCatalog({cache:f.cache(),readSeed:vi.fn().mockRejectedValue(Error('seed unused')),now:f.now}));
 const view=await s.refresh();
 expect(view.status).toMatchObject({source:'signed-cache',mode:'verified',snapshotVerified:true,policyFresh:true,errorCode:'network'});
 expect(view.games[0].recipes).toHaveLength(1); expect(view.games[0].recipes[0].id).toBe('synthetic-guide');
});
