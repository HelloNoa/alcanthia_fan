const integer=(value,min,max)=>Math.max(min,Math.min(max,Math.floor(Number(value)||min)));
export function normalizeGrowth(member,gd){
  const seen=new Set();
  return {level:integer(member.level,1,100),refinements:member.equip?(Array.isArray(member.refinements)?member.refinements:[]).filter(r=>{
    if(!r||!gd.refinement_effects?.[r.effect]||seen.has(r.effect))return false;
    seen.add(r.effect);return true;
  }).map(r=>({effect:r.effect,enhancement:integer(r.enhancement,0,3)})):[]};
}
export function growthEditor(member,gd,onChange){
  Object.assign(member,normalizeGrowth(member,gd));
  const root=document.createElement('div');root.className='combat-growth';
  const draw=()=>{
    root.replaceChildren();
    const label=document.createElement('label');label.textContent='모험가 레벨 ';
    const level=document.createElement('input');level.type='number';level.min=1;level.max=100;level.value=member.level;level.setAttribute('aria-label','모험가 레벨');level.style.width='5em';
    level.addEventListener('change',()=>{member.level=integer(level.value,1,100);level.value=member.level;onChange();});label.append(level);root.append(label);
    if(!member.equip)return;
    const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent=`장비 재련 (${member.refinements.length}개)`;details.append(summary);root.append(details);
    for(const [effect,def] of Object.entries(gd.refinement_effects||{})){
      const row=document.createElement('label');row.style.cssText='display:flex;gap:8px;align-items:center;margin:4px 0';row.title=def.description||'';
      const name=document.createElement('span');name.textContent=def.name;const select=document.createElement('select');select.setAttribute('aria-label',`${def.name} 재련`);
      for(let n=-1;n<=3;n++){const opt=document.createElement('option');opt.value=n;opt.textContent=n<0?'없음':`${n}강 (+${def.step*(n+1)}%)`;select.append(opt);}
      select.value=member.refinements.find(r=>r.effect===effect)?.enhancement??-1;
      select.addEventListener('change',()=>{member.refinements=member.refinements.filter(r=>r.effect!==effect);if(+select.value>=0)member.refinements.push({effect,enhancement:+select.value});summary.textContent=`장비 재련 (${member.refinements.length}개)`;onChange();});row.append(name,select);details.append(row);
    }
  };draw();return root;
}
