import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MI, buildAlly, buildEnemy, simulate, winRate} from '../js/battle.js';
const gd=JSON.parse(readFileSync(new URL('../data/gamedata.json',import.meta.url)));
const hit={id:'hit',name:'hit',type:'attack',coefficient:1,mpCost:0,cooldown:0};
const unit=(id,skills=[hit])=>({id,name:id,rawAtk:10,rawDef:0,baseAtk:10,baseDef:0,maxHp:1000,maxMp:100,skills});
const side=(units,potions=[])=>({units,potions,skills:{crystalDivination:0}});
const fight=(a,b)=>MI({seed:123,ally:side(a),enemy:side(b),rule:'ally_first_interleaved'});
test('production damage, cooldown and new gems are in the catalog',()=>{
 assert.equal(gd.potion_combat.meteor_potion.effects[0][0].coefficient,.25);
 assert.equal(gd.potion_combat.lava_essence.effects[0][0].coefficient,1);
 assert.deepEqual([0,1,2,3,4].map(e=>gd.potion_combat.red_essence.effects[e][0].flat),[1,1,2,2,3]);
 assert.equal(gd.potion_combat.red_essence.effects[0][0].singleSkill,true);
 assert.ok(gd.items.opal && gd.items.pearl && gd.gem_effects.opal);
 assert.equal(gd.monsters.wolf.hp,54);
 assert.equal(gd.equipment_stats.dia_crown.mp,50);
 assert.equal(gd.adventurers.sorin.skills.find(s=>s.type==='attack_aoe_mp_burn').cooldown,3);
 assert.ok(gd.adventurers.sorin.skills.some(s=>s.type==='restore_mp'));
});
test('attacking skills wait on first use while immediate buffs can act',()=>{
 const attack={...hit,id:'strong',coefficient:2,cooldown:2};
 const result=fight([unit('a',[attack,hit])],[unit('b',[])]);
 const attacks=result.events.filter(e=>e.actorId==='a' && e.type==='skill');
 assert.deepEqual(attacks.slice(0,3).map(e=>e.skillId),['hit','hit','strong']);
});
test('time uses actions and enemy crowd-control skips count as one second',()=>{
 const stun={id:'stun',name:'stun',type:'status',mpCost:0,cooldown:20,immediate:true,effects:[{op:'status',effectId:'stun',target:'enemy_one',status:'stun',durationActions:1}]};
 const result=fight([unit('a',[stun,hit])],[unit('b')]);
 const skips=result.events.filter(e=>e.skippedActorId==='b').length;
 assert.ok(skips>0);
 assert.equal(result.durationMs,result.totalActions*2000-skips*1000);
});
test('combat stops at 200 actions even when nobody can act',()=>{
 const result=fight([unit('a',[])],[unit('b',[])]);
 assert.equal(result.totalActions,200);assert.equal(result.timedOut,true);
 assert.equal(result.durationMs,400000);
});
test('nightmare multiplies every monster stat by difficulty plus one',()=>{
 const normal=buildEnemy(['wolf'],gd,0)[0], nightmare=buildEnemy(['wolf'],gd,3)[0];
 for(const key of ['maxHp','maxMp','baseAtk','baseDef'])assert.equal(nightmare[key],normal[key]*4);
});
test('duplicate opals apply only the highest level and require equipment',()=>{
 const gems=[{itemCode:'opal',enhancement:2},{itemCode:'opal',enhancement:5}];
 const a=buildAlly([{id:'kai',equip:'dia_sword',engraved:gems}],gd)[0];
 const b=buildAlly([{id:'kai',equip:'dia_sword',engraved:[gems[1]]}],gd)[0];
 for(const key of ['maxHp','maxMp','baseAtk','baseDef'])assert.equal(a[key],b[key]);
 assert.equal(a.baseAtk,gd.adventurers.kai.atk+25+6);
});
test('duration histogram agrees with mean and victory count',()=>{
 const party={adventurers:[{id:'kai',equip:'dia_sword',equipEnh:10}],potions:[]};
 const result=winRate(party,'beginner_forest',gd,8);
 const entries=Object.entries(result.winDurationCounts);
 assert.equal(entries.reduce((s,[,n])=>s+n,0),result.wins);
 assert.equal(entries.reduce((s,[ms,n])=>s+Number(ms)*n,0)/result.wins,result.avgDurationMsOnWin);
 const sample=simulate(party,'beginner_forest',gd,1);
 assert.ok(sample.totalActions>0 && sample.durationMs>0);
});
