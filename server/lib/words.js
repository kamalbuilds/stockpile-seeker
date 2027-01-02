// Shared by the barcode matcher (match.js) and the statement import (statement.ts).
// Aliases that are also ordinary words or names: "Apple & Eve", "Gold Peak" and "GOLD'S GYM" are other businesses.
// They count only when they are the whole brand or merchant.
export const GENERIC =
  "apple,always,ariel,axe,bounty,circle,claude,converse,corona,costa,crest,dawn,domex,dove,echo,galaxy,glad,halls,jordan,lux,magnum,meta,modelo,nest,pacifico,pixel,quaker,rin,ritz,scott,shell,spam,sting,strategy,surface,switch,tang,target,tide,trident,trojan,tyson,vim,visa,wall's".split(
    ',',
  )
// A metal, not a maker: the word "Gold" on a pack or a statement line never means the buyer bought gold.
export const NEVER = ['gold']
