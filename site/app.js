import { inCents, split } from './basket.js'

const spend = [
  { id: 'amazon', name: 'Amazon', cents: 2300 },
  { id: 'mcdonalds', name: "McDonald's", cents: 1200 },
  { id: 'coca-cola', name: 'Coca-Cola', cents: 600 },
  { id: 'netflix', name: 'Netflix', cents: 400 },
  { id: null, name: 'Corner shop', cents: 3000 },
]
let budget = 10
const $ = (s) => document.querySelector(s)
const money = (n) => '$' + n.toFixed(2)
const el = (tag, text, className = '') => Object.assign(document.createElement(tag), { textContent: text, className })

function step(label, sign, onClick) {
  const b = el('button', sign)
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.onclick = onClick
  return b
}

// One row per place you spent: what it cost, and the stock it buys on Friday.
const rows = spend.map((s) => {
  const row = el('li', '', 'row')
  const name = el('span', s.name, 'who')
  const note = el('small', '')
  const stock = el('b', '')
  const change = (by) => () => {
    s.cents = Math.min(20000, Math.max(0, s.cents + by))
    draw()
  }
  name.append(note)
  row.append(name, step(`Spend less at ${s.name}`, '−', change(-200)), step(`Spend more at ${s.name}`, '+', change(200)), stock)
  $('#rows').append(row)
  return (cents) => {
    const spent = `spent ${money(s.cents / 100)}`
    note.textContent = s.id
      ? s.cents && !cents ? `${spent}, under $1 of tokens` : spent
      : s.cents && !cents ? `${spent}, no S&P 500 under $5` : `${spent}, buys S&P 500`
    stock.textContent = money(cents / 100)
  }
})

function draw() {
  const { legs, index } = split(spend, budget * 1e6)
  const shown = inCents([...legs.map((l) => l.micros), index])
  spend.forEach((s, i) => rows[i](s.id ? (shown[legs.findIndex((l) => l.id === s.id)] ?? 0) : shown.at(-1)))
  $('#budget').textContent = money(budget)
  $('#empty').hidden = legs.length > 0 || index > 0
}

$('#less').onclick = () => { budget = Math.max(1, budget - 1); draw() }
$('#more').onclick = () => { budget = Math.min(100, budget + 1); draw() }
draw()
$('.till').hidden = false
