import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MI,buildAlly,simulate,simulateRaid} from '../js/battle.js';
import {parseItemKey} from '../js/item_key.js';
import {normalizeRaidProfile} from '../js/raid_profile.js';
const gd=JSON.parse(readFileSync(new URL('../data/gamedata.json',import.meta.url)));
test('level scales base stats before equipment and stat refinement',()=>{
 const a={id:'sorin',level:21,equip:'dia_scepter',equipEnh:2,engraved:[{itemCode:'opal',enhancement:1}],refinements:[{effect:'atk_percent',enhancement:3},{effect:'mp_percent',enhancement:1}]};
 const [u]=buildAlly([a],gd); const base=gd.adventurers.sorin,eq=gd.equipment_stats.dia_scepter;
 assert.equal(u.rawAtk,base.atk*2);
 assert.equal(u.baseAtk,(base.atk*2+eq.atk*3+2)*1.08);
 assert.equal(u.maxMp,(base.mp*1.4+eq.mp*3+4)*1.12);
 assert.equal(u.targetKind,'adventurer');
 assert.equal(buildAlly([{...a,equip:undefined}],gd)[0].refinements.length,0);
});
test('profile imports level and refinement with gems and combined item flags',()=>{
 const key='dia_scepter+9(opal+2,)[atk_percent+1,evasion+3]~tsb';
 assert.equal(parseItemKey(key).code,'dia_scepter');
 const profile=normalizeRaidProfile({gardenRaidDefenseParty:{adventurerIds:['sorin'],levels:{sorin:32},equipment:{sorin:{itemKey:key}}}},gd);
 assert.deepEqual(profile.errors,[]);
 assert.equal(profile.party.adventurers[0].level,32);
 assert.deepEqual(profile.party.adventurers[0].refinements,[{effect:'atk_percent',enhancement:1},{effect:'evasion',enhancement:3}]);
 assert.deepEqual(profile.party.adventurers[0].engraved,[{itemCode:'opal',enhancement:2}]);
});
test('new zone and all five potions simulate with leveled refined parties',()=>{
 const party={adventurers:[{id:'sorin',level:40,equip:'dia_scepter',equipEnh:5,refinements:Object.keys(gd.refinement_effects).map(effect=>({effect,enhancement:3}))}],potions:[]};
 for(const code of ['cushion_potion','nap_potion','aftershock_potion','leap_potion','requiem_potion']){
  party.potions=[{code,enh:5}];
  const adventure=simulate(party,'leyline_cradle',gd,42);
  assert.ok(Number.isFinite(adventure.totalActions));
  const raid=simulateRaid(party,{...party,potions:[]},gd,'ally_first_interleaved',42);
  assert.ok(raid.events.every(e=>(e.snapshots||[]).every(u=>Number.isFinite(u.hp)&&Number.isFinite(u.mp))));
 }
});

test('PvP damage refinement applies only against adventurers',()=>{
 const hit={id:'hit',name:'hit',type:'attack',coefficient:1,mpCost:0,cooldown:0};
 const unit=(id)=>({id,name:id,rawAtk:10,rawDef:0,baseAtk:10,baseDef:0,maxHp:1000,maxMp:0,skills:[hit]});
 const damage=targetKind=>{
  const a={...unit('a'),refinements:[{effect:'pvp_damage',enhancement:3}]},b={...unit('b'),targetKind};
  const r=MI({seed:42,ally:{units:[a],potions:[],skills:{}},enemy:{units:[b],potions:[],skills:{}},rule:'ally_first_interleaved'});
  return -r.events.find(e=>e.type==='skill'&&e.actorId==='a').hpChanges.find(c=>c.unitId==='b').delta;
 };
 assert.ok(Math.abs(damage('adventurer')/damage('monster')-1.16)<1e-10);
});
