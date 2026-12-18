'use strict';
// AUTO-COPIED from index.html (LOGIC block). Do not edit by hand.

const SUIT_SYM = ['♠︎','♥︎','♦︎','♣︎'];
const SUIT_NAME = ['پیک','دل','خشت','گشنیز'];
const rankLabel = r => ({11:'J',12:'Q',13:'K',14:'A'})[r] || String(r);
const cardId = (s,r) => s*13 + (r-2);
function makeDeck(){ const d=[]; for(let s=0;s<4;s++) for(let r=2;r<=14;r++) d.push({id:cardId(s,r),suit:s,rank:r}); return d; }
function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
function legalMoves(hand,led){
  if(led==null) return hand.slice();
  const f=hand.filter(c=>c.suit===led);
  return f.length ? f : hand.slice();
}
function trickWinner(trick,trump){
  let best=trick[0];
  for(let i=1;i<trick.length;i++){
    const t=trick[i];
    if(t.card.suit===best.card.suit){ if(t.card.rank>best.card.rank) best=t; }
    else if(t.card.suit===trump) best=t;
  }
  return best.seat;
}
function beatsCard(c,best,trump){
  if(c.suit===best.suit) return c.rank>best.rank;
  return c.suit===trump;
}
const power = (c,trump) => (c.suit===trump?100:0)+c.rank;
function isBoss(c,hand,played){
  for(let r=c.rank+1;r<=14;r++){
    const id=cardId(c.suit,r);
    if(!played.has(id) && !hand.some(h=>h.id===id)) return false;
  }
  return true;
}
function suitCounts(hand){ const n=[0,0,0,0]; hand.forEach(c=>n[c.suit]++); return n; }
function aiPickTrump(hand){
  const sc=[0,0,0,0];
  for(const c of hand){
    sc[c.suit]+=3;
    sc[c.suit]+= c.rank===14?5 : c.rank===13?3.5 : c.rank===12?2 : c.rank===11?1.2 : c.rank/28;
  }
  let b=0; for(let s=1;s<4;s++) if(sc[s]>sc[b]) b=s;
  return b;
}
function aiPickTrumpLv(hand,level){
  if(level==='easy'){
    const n=suitCounts(hand); const mx=Math.max(...n);
    const cands=[0,1,2,3].filter(s=>n[s]===mx);
    return cands[Math.floor(Math.random()*cands.length)];
  }
  return aiPickTrump(hand);
}
function lowestDiscard(hand,legal,trump,led){
  if(led!=null && legal.every(c=>c.suit===led)) return legal.slice().sort((a,b)=>a.rank-b.rank)[0];
  const nonT=legal.filter(c=>c.suit!==trump);
  const pool=(nonT.length?nonT:legal).slice();
  const cnt=suitCounts(hand);
  pool.sort((a,b)=>a.rank-b.rank || cnt[a.suit]-cnt[b.suit]);
  return pool[0];
}
function aiLead(hand,legal,trump,played){
  const nonT=legal.filter(c=>c.suit!==trump);
  const bossNT=nonT.filter(c=>isBoss(c,hand,played)).sort((a,b)=>b.rank-a.rank);
  if(bossNT.length) return bossNT[0];
  const trumps=legal.filter(c=>c.suit===trump).sort((a,b)=>b.rank-a.rank);
  const bossT=trumps.filter(c=>isBoss(c,hand,played));
  if(bossT.length) return bossT[0];
  if(trumps.length>=5) return trumps[0];
  if(nonT.length){
    const cnt=suitCounts(hand);
    nonT.sort((a,b)=>cnt[a.suit]-cnt[b.suit] || a.rank-b.rank);
    return nonT[0];
  }
  return trumps[trumps.length-1];
}
function aiFollow(hand,legal,led,ctx,seat){
  const {trick,trump,played}=ctx;
  let cur=trick[0];
  for(let i=1;i<trick.length;i++){ if(beatsCard(trick[i].card,cur.card,trump)) cur=trick[i]; }
  const partnerWinning = (cur.seat%2)===(seat%2);
  if(partnerWinning) return lowestDiscard(hand,legal,trump,led);
  const wins=legal.filter(c=>beatsCard(c,cur.card,trump));
  if(wins.length){
    const last = trick.length===3;
    if(!last){
      const boss=wins.filter(c=>isBoss(c,hand,played)).sort((a,b)=>power(a,trump)-power(b,trump));
      if(boss.length) return boss[0];
    }
    return wins.slice().sort((a,b)=>power(a,trump)-power(b,trump))[0];
  }
  return lowestDiscard(hand,legal,trump,led);
}
function aiChoose(ctx,seat){
  const hand=ctx.hands[seat];
  const led=ctx.trick.length?ctx.trick[0].card.suit:null;
  const legal=legalMoves(hand,led);
  if(legal.length===1) return legal[0];
  if(led==null) return aiLead(hand,legal,ctx.trump,ctx.played);
  return aiFollow(hand,legal,led,ctx,seat);
}
// difficulty: easy = often random, no card memory; medium = rare slips, no memory; hard = full memory
function aiChooseLv(ctx,seat,level){
  const hand=ctx.hands[seat];
  const led=ctx.trick.length?ctx.trick[0].card.suit:null;
  const legal=legalMoves(hand,led);
  if(legal.length===1) return legal[0];
  if(level==='hard') return aiChoose(ctx,seat);
  const slip = level==='easy' ? 0.5 : 0.08;
  if(Math.random()<slip) return legal[Math.floor(Math.random()*legal.length)];
  return aiChoose({...ctx,played:new Set()},seat);
}
function handOutcome(hakem,tricks){
  const winner = tricks[0]>=7 ? 0 : 1;
  const loser = 1-winner;
  const kot = tricks[loser]===0;
  const hakemTeam = hakem%2;
  const hakemWon = winner===hakemTeam;
  let points=1;
  if(kot) points = hakemWon ? 2 : 3;
  return {winner,kot,points,hakemWon,newHakem: hakemWon ? hakem : (hakem+1)%4};
}

module.exports={makeDeck,shuffle,legalMoves,trickWinner,handOutcome,aiChooseLv,aiPickTrumpLv,cardId};
