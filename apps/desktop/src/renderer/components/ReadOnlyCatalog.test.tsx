import { init } from '@noriginmedia/norigin-spatial-navigation';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CatalogNotice, GameCatalogNotice, ReadOnlyCatalogDetails } from './ReadOnlyCatalog';
import type { GameCatalogStatus, ReadOnlyRecipe } from '@shared/types';
init({debug:false,visualDebug:false});
beforeEach(() => { (window as any).loadkit = {}; });
afterEach(() => vi.useRealTimers());
const status = (overrides: Partial<GameCatalogStatus> = {}): GameCatalogStatus => ({ mode:'read-only',source:'signed-cache',version:1,issuedAt:Date.now(),expiresAt:Date.now()+3600000,policyFresh:true,refreshing:false,lastCheckedAt:null,nextRefreshAt:null,error:null,errorCode:null,automaticApply:false,snapshotVerified:true,freshnessReason:'fresh',...overrides });
it('main freshness refusal cannot be promoted by apparently fresh timestamps',()=>{
 render(<CatalogNotice status={status({policyFresh:false,freshnessReason:'clock-behind'})}/>);
 expect(screen.queryByText('Catalog policy is current.')).toBeNull();
});
it('expires freshness and never locally re-promotes after clock rollback',async()=>{
 vi.useFakeTimers(); const now=Date.now(); const observation=status({issuedAt:now,expiresAt:now+10000}); const view=render(<CatalogNotice status={observation}/>);
 expect(screen.getByText('Catalog policy is current.')).toBeTruthy();await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});expect(screen.queryByText('Catalog policy is current.')).toBeNull();
 vi.setSystemTime(now-30000);await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});
 expect(Date.now()).toBe(now); expect(observation.expiresAt).toBeGreaterThan(Date.now());
 expect(screen.queryByText('Catalog policy is current.')).toBeNull();
 view.rerender(<CatalogNotice status={{...observation}}/>);expect(screen.getByText('Catalog policy is current.')).toBeTruthy();
});
it('latest status failure is visible and older completion cannot restore it',async()=>{
 let done!:(value:GameCatalogStatus)=>void;let notify!:()=>void;
 window.loadkit.getGameCatalogStatus=vi.fn().mockImplementationOnce(()=>new Promise(r=>{done=r;})).mockRejectedValue(Error('offline'));
 window.loadkit.onGameCatalogChanged=listener=>{notify=listener;return()=>{};};render(<GameCatalogNotice/>);
 await act(async()=>{});
 await act(async()=>{notify();});expect(screen.getAllByText(/Catalog guidance is unavailable/).length).toBeGreaterThan(0);
 await act(async()=>done(status()));expect(screen.queryByText('Catalog policy is current.')).toBeNull();
});
it('renders v2 pins, descriptor metadata and unresolved instructions without executable controls',()=>{
 const pin={id:'fixture-pin',revision:7};const recipe:ReadOnlyRecipe={id:'guide',title:'Guide',category:'mod',riskClass:'standard',problem:'',introText:'',prerequisitesText:'',caveatsText:'',appliesTo:[],provenance:[],verifiedOn:[],automaticApply:false,
 downloads:[{artifact:pin,deliveryId:'delivery',sha256:'a'.repeat(64),byteLength:5,downloadPath:'/downloads/delivery/content'}],
 steps:[{kind:'prefix-exec',prefixExecArtifact:pin,prefixExecArgs:null,prefixExecWorkingDir:{kind:'unresolved-instruction',text:'<game folder>'}},{kind:'artifact',artifact:pin,artifactDest:'<downloads>/fixture.zip'},{kind:'archive',artifact:pin,artifactDest:'.'}]};
 render(<ReadOnlyCatalogDetails catalog={{...status(),gameId:'game',recipes:[recipe]}}/>);fireEvent.click(screen.getByRole('button',{name:/Guide/}));
 expect(screen.getAllByText(/fixture-pin/)).toHaveLength(3);expect(screen.getByText(/<game folder>/)).toBeTruthy();expect(screen.getAllByText(/5 bytes/)).toHaveLength(3);
 expect(screen.queryByRole('link')).toBeNull();expect(screen.queryByRole('button',{name:/apply|install|download/i})).toBeNull();
});
it('renders an origin download with its source URL and fingerprint, as text rather than a link',()=>{
 const pin={id:'origin-pin',revision:2};const recipe:ReadOnlyRecipe={id:'guide',title:'Guide',category:'mod',riskClass:'standard',problem:'',introText:'',prerequisitesText:'',caveatsText:'',appliesTo:[],provenance:[],verifiedOn:[],automaticApply:false,
 downloads:[{kind:'origin',artifact:pin,originUrl:'https://github.com/o/r/releases/download/v1/tool.zip',sha256:'b'.repeat(64)}],
 steps:[{kind:'artifact',artifact:pin,artifactDest:'<downloads>/tool.zip'}]};
 render(<ReadOnlyCatalogDetails catalog={{...status(),gameId:'game',recipes:[recipe]}}/>);fireEvent.click(screen.getByRole('button',{name:/Guide/}));
 expect(screen.getByText(/Original source: https:\/\/github.com\/o\/r\/releases\/download\/v1\/tool.zip/)).toBeTruthy();
 expect(screen.getByText(/Size not pinned · SHA-256 b{64}/)).toBeTruthy();
 expect(screen.queryByText(/Delivery /)).toBeNull();expect(screen.queryByRole('link')).toBeNull();
});
