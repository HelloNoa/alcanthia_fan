import { normalizeGrowth } from "./combat_growth.js";
import { runBattle, setBattleItems } from "./battle_engine.js";
const AB = Object.freeze({crystalDivination:0,extraLoot:0,potionPreserve:0});
function onyxDamageMultiplier(gems) {
  const levels = (gems || []).filter(g => g?.itemCode === "refined_onyx").map(g => g.enhancement);
  return levels.length ? .95 ** (Math.max(...levels) + 1) : 1;
}
function MI(input) {
  if (!input.ally.units.length || !input.enemy.units.length) return {victory:!input.enemy.units.length,events:[],totalTurns:0,totalActions:0,durationMs:0,rngAfter:input.seed|1};
  const result = runBattle(input);
  const enemies = new Set(input.enemy.units.map(u => u.id));
  const skipped = result.events.filter(e => e.type === "status_effect" && enemies.has(e.skippedActorId)).length;
  return {...result, durationMs:(result.totalActions - skipped / 2) * 2000};
}
function scaleEquip(b, e, gems=[]){
  if(!b) return null;
  const s=Math.max(1,(e||0)+1), opal=Math.max(0,...gems.filter(g=>g?.itemCode==="opal").map(g=>g.enhancement+1));
  return {atk:(b.atk||0)*s+opal,def:(b.def||0)*s+opal,hp:(b.hp||0)*s+opal*2,mp:(b.mp||0)*s+opal*2};
}
function nightmareFactor(e){ return 1 + Math.max(0, Math.floor(+e || 0)); }
export function buildAlly(advList, gd, raid=false){
  const seen = new Set();
  return advList.filter(a=>a&&a.id).map((a,idx)=>{ const adv=gd.adventurers[a.id]; if(!adv) throw new Error("모험가 없음: "+a.id);
    if(seen.has(a.id)) throw new Error("같은 모험가는 한 번만 편성할 수 있습니다: "+adv.name);
    seen.add(a.id);
    const {level, refinements}=normalizeGrowth(a,gd);
    const grown={...adv,atk:adv.atk*(100+5*(level-1))/100,def:adv.def*(100+5*(level-1))/100,hp:adv.hp*(100+2*(level-1))/100,mp:adv.mp*(100+2*(level-1))/100};
    const bonus=key=>1+(gd.refinement_effects?.[key]?.step||0)*((refinements.find(r=>r.effect===key)?.enhancement??-1)+1)/100;
    const eq=a.equip?scaleEquip(gd.equipment_stats[a.equip], a.equipEnh||0, a.engraved||[]):null;
    return { id:`${a.id}_${idx}`, name:adv.name, level, refinements, targetKind:"adventurer", spriteKey:adv.spriteKey, rawAtk:grown.atk, rawDef:grown.def,
      baseAtk:(grown.atk+(eq?.atk||0))*bonus("atk_percent"), baseDef:(grown.def+(eq?.def||0))*bonus("def_percent"), equipmentItemCode:a.equip,
      maxHp:Math.max(1,(grown.hp+(eq?.hp||0))*bonus("hp_percent")), maxMp:Math.max(0,(grown.mp+(eq?.mp||0))*bonus("mp_percent")), smart:true, skills:adv.skills, engravedGems:(a.engraved||[]).filter(Boolean),
      ...(raid?{damageTakenMultiplier:onyxDamageMultiplier(a.engraved)}:{}) }; });
}
export function buildEnemy(monIds, gd, difficulty=0){
  const mult=nightmareFactor(difficulty);
  return monIds.map((mid,idx)=>{ const m=gd.monsters[mid]; if(!m) throw new Error("몬스터 없음: "+mid);
    return { id:`${mid}_${idx}`, name:m.name, targetKind:"monster", spriteKey:m.spriteKey, rawAtk:m.atk*mult, rawDef:m.def*mult, baseAtk:m.atk*mult, baseDef:m.def*mult, maxHp:m.hp*mult, maxMp:m.mp*mult, smart:true, skills:m.skills }; });
}
function buildPotions(potList, gd){
  return (potList||[]).map(p=>{ const pc=gd.potion_combat?.[p.code]; if(!pc) return null; const enh=Math.max(0,Math.min(40,p.enh||0));
    return { itemCode:p.code, enhancement:enh, effects:(pc.effects[enh]||[]).map(o=>({...o})) }; }).filter(Boolean);
}
export function simulate(party, zoneId, gd, seed){
  setBattleItems(gd.items||{});
  const zone=gd.zones[zoneId]; if(!zone) throw new Error("존 없음: "+zoneId);
  const ally={ units:buildAlly(party.adventurers, gd), potions:buildPotions(party.potions, gd), skills:party.skills||{...AB} };
  const enemy={ units:buildEnemy(zone.monsters, gd, party.difficulty||0), potions:[], skills:{...AB} };
  return MI({ seed:(seed>>>0)||1, ally, enemy, rule:zone.rule.startsWith("enemy") ? "enemy_first_interleaved" : "ally_first_interleaved" });
}
export function winRate(party, zoneId, gd, trials=200, seedBase=1){
  let win=0, turns=0, lossTurns=0, winMs=0, lossMs=0;
  const winDurationCounts={};
  const winTurnCounts={};
  for(let i=0;i<trials;i++){
    const r=simulate(party, zoneId, gd, ((seedBase+i*2654435761)>>>0)||1);
    if(r.victory){winMs+=r.durationMs;winDurationCounts[r.durationMs]=(winDurationCounts[r.durationMs]||0)+1;win++; turns+=r.totalTurns; winTurnCounts[r.totalTurns]=(winTurnCounts[r.totalTurns]||0)+1;}
    else {lossTurns+=r.totalTurns;lossMs+=r.durationMs;}
  }
  const losses=trials-win;
  return { trials, wins:win, losses, rate:win/trials, avgTurnsOnWin: win? turns/win : null, avgTurnsOnLoss: losses? lossTurns/losses : null, winTurnCounts, winDurationCounts, avgDurationMsOnWin:win?winMs/win:null, avgDurationMsOnLoss:losses?lossMs/losses:null };
}

const RAID_SKILLS = Object.freeze({ crystalDivination:5, extraLoot:0, potionPreserve:0 });

function buildRaidSide(party, gd, prefix){
  const units=buildAlly(party?.adventurers||[], gd, true).map(unit=>({...unit,id:`${prefix}${unit.id}`}));
  return {
    units,
    potions:buildPotions(party?.potions||[], gd),
    skills:{...RAID_SKILLS},
  };
}

export function simulateRaid(attacker, defender, gd, rule="enemy_first_interleaved", seed=1){
  setBattleItems(gd.items||{});
  const ally=buildRaidSide(attacker, gd, "raid_attacker_");
  const enemy=buildRaidSide(defender, gd, "raid_defender_");
  if (!ally.units.length || !enemy.units.length) {
    const victory = !enemy.units.length;
    return { victory, totalTurns:0, totalActions:0, durationMs:0, rngAfter:seed|1, events:[
      {type:"battle_start",turn:0,allies:ally.units,enemies:enemy.units,snapshots:[]},
      {type:"battle_end",turn:0,victory},
    ] };
  }
  return MI({seed:(seed>>>0)||1,ally,enemy,rule});
}

export function raidWinRate(attacker, defender, gd, rule="enemy_first_interleaved", trials=1000, seedBase=1){
  let wins=0, winTurns=0, lossTurns=0;
  const winTurnCounts={};
  for(let index=0;index<trials;index++){
    const seed=((seedBase+index*2654435761)>>>0)||1;
    const result=simulateRaid(attacker,defender,gd,rule,seed);
    if(result.victory){
      wins+=1;
      winTurns+=result.totalTurns;
      winTurnCounts[result.totalTurns]=(winTurnCounts[result.totalTurns]||0)+1;
    }else{
      lossTurns+=result.totalTurns;
    }
  }
  const losses=trials-wins;
  return {
    trials,
    wins,
    losses,
    rate:wins/trials,
    avgTurnsOnWin:wins?winTurns/wins:null,
    avgTurnsOnLoss:losses?lossTurns/losses:null,
    winTurnCounts,
  };
}
export { MI };

// A duel uses the same seed for both alternating-initiative rounds. A split
// result or a timeout is a draw, rather than a weighted raid win probability.
export function duelOutcome(rounds) {
  if (rounds.every(round => !round.timedOut && round.victory)) return "attack_win";
  if (rounds.every(round => !round.timedOut && !round.victory)) return "defense_win";
  return "draw";
}
export function simulateDuel(attacker, defender, gd, seed = 1) {
  const rounds = ["ally_first_interleaved", "enemy_first_interleaved"]
    .map(rule => simulateRaid(attacker, defender, gd, rule, seed));
  return { rounds, outcome: duelOutcome(rounds) };
}
export function duelWinRate(attacker, defender, gd, trials = 1000, seedBase = 1) {
  let wins = 0, losses = 0, draws = 0;
  for (let i = 0; i < trials; i++) {
    const result = simulateDuel(attacker, defender, gd, ((seedBase + i * 2654435761) >>> 0) || 1);
    if (result.outcome === "attack_win") wins++;
    else if (result.outcome === "defense_win") losses++;
    else draws++;
  }
  return { trials, wins, losses, draws, rate: wins / trials, drawRate: draws / trials, lossRate: losses / trials };
}
