import { readFileSync } from 'node:fs';
const pool = JSON.parse(readFileSync(new URL('../data/gacha_pools.json', import.meta.url))).pools.find(p => p.id === 'standard_hangar');
const {ssrHardPity, ssrSoftPityStart, ssrSoftPityStepRate} = pool.pity;
const ssr = pool.entries.filter(e => e.rarity === 'SSR');
const weight = entries => entries.reduce((n,e) => n+e.weight,0);
const mech = weight(ssr.filter(e=>e.itemType==='mecha')) / weight(ssr);
const chance = i => i >= ssrHardPity ? 1 : mech*Math.min(1,pool.rates.SSR + Math.max(0,i-ssrSoftPityStart+1)*ssrSoftPityStepRate);
import assert from 'node:assert/strict';
function firstMechaDue(count, pity, elapsedDays) {
  return count === 0 && (pity >= 20 || elapsedDays >= 6);
}
for (let pulls = 0; pulls < 20; pulls++) {
  assert.equal(firstMechaDue(0, pulls, 5), false);
  assert.equal(firstMechaDue(0, pulls, 6), true);
}
assert.equal(firstMechaDue(0, 20, 4), true);
assert.equal(firstMechaDue(1, 20, 6), false);
let mean = 0, survival = 1;
for(let i=1;i<=ssrHardPity;i++){mean+=survival; survival*=1-chance(i)}
let seed=20261224;
function random(){seed=seed*16807%2147483647;return seed/2147483647}
const runs=50000, weeks=[0,0,0], totals=[];
let complete=0, by130=0;
for(let r=0;r<runs;r++){
  let pity=0, crystals=0, count=0, weekly=0;
  const owned=new Set();
  for(let d=0;d<150;d++){
    if(firstMechaDue(count, pity, d)){
      count++; weekly++; owned.add(Math.floor(d/7)%6);
    }
    crystals+=180;
    const pulls=2+Math.floor(crystals/160)+Number(d%7===6)+Number(d===0);
    crystals%=160;
    for(let i=0;i<pulls;i++){
      pity++;
      if(firstMechaDue(count, pity, d) || random()<chance(pity)){
        pity=0;count++;weekly++;owned.add(Math.floor(d/7)%6);
      }
    }
    if(d===6) assert.ok(owned.size >= 1);
    if(d%7===6){weeks[Math.min(2,weekly)]++;weekly=0}
    if(d===129 && owned.size===6)by130++;
  }
  if(owned.size===6)complete++;
  totals.push(count);
}
totals.sort((a,b)=>a-b);
console.log({mean, weeklyDistribution:weeks.map(n=>n/(21*runs)), average:totals.reduce((a,b)=>a+b)/runs, percentiles:[.1,.5,.9].map(q=>totals[q*runs]),by130:by130/runs,complete:complete/runs});
